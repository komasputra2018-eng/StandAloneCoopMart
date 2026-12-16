import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
  bankStatements,
  productCatalog,
  receiptRecords,
  users,
  vendingWorkspaces,
  workspaceArchives,
  workspaceSettings,
} from './schema.ts';
import type {
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  BankStatementResult,
  CatalogProduct,
  CatalogProductInput,
  DailyZReadSettlement,
  PosImportBatch,
  PosTemplate,
  RaciCode,
  RaciMatrix,
  RaciModuleId,
  RbacMatrix,
  ReceiptRecord,
  ReportVendingPrefs,
  RoleId,
  VendingWorkspaceData,
  VersionDomain,
  WorkspaceArchiveRecord,
  WorkspaceVersions,
} from '../types/app.ts';
import { DEFAULT_RACI } from '../services/rbacDefaults.ts';
import { buildCarryForwardVendingState } from '../services/stockCore.ts';
import { normalizeCategorySelection, normalizeUom } from '../services/retailTaxonomy.ts';

export const WORKSPACE_VERSIONS_KEY = 'workspace_versions';

export const DEFAULT_WORKSPACE_VERSIONS: WorkspaceVersions = {
  receipts: 'v0',
  statements: 'v0',
  vending: 'v0',
  settlements: 'v0',
  posTemplates: 'v0',
  reportPrefs: 'v0',
  config: 'v0',
  products: 'v0',
  updatedBy: {},
};

export class ConflictDbError extends Error {
  readonly domain: VersionDomain;
  readonly currentVersion: string;
  readonly updatedBy: string;

  constructor(domain: VersionDomain, currentVersion: string, updatedBy: string) {
    super(`Concurrent edit conflict on ${domain}: server version is ${currentVersion}`);
    this.name = 'ConflictDbError';
    this.domain = domain;
    this.currentVersion = currentVersion;
    this.updatedBy = updatedBy;
  }
}

function normalizeVersions(raw: unknown): WorkspaceVersions {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<WorkspaceVersions>;
  return {
    receipts: typeof src.receipts === 'string' && src.receipts ? src.receipts : 'v0',
    statements: typeof src.statements === 'string' && src.statements ? src.statements : 'v0',
    vending: typeof src.vending === 'string' && src.vending ? src.vending : 'v0',
    settlements: typeof src.settlements === 'string' && src.settlements ? src.settlements : 'v0',
    posTemplates: typeof src.posTemplates === 'string' && src.posTemplates ? src.posTemplates : 'v0',
    reportPrefs: typeof src.reportPrefs === 'string' && src.reportPrefs ? src.reportPrefs : 'v0',
    config: typeof src.config === 'string' && src.config ? src.config : 'v0',
    products: typeof src.products === 'string' && src.products ? src.products : 'v0',
    updatedBy:
      src.updatedBy && typeof src.updatedBy === 'object' && !Array.isArray(src.updatedBy)
        ? { ...src.updatedBy }
        : {},
  };
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function bumpVersionsInTx(
  tx: DbTx,
  domains: VersionDomain[],
  actorEmail: string,
  expected?: { domain: VersionDomain; version?: string },
): Promise<{ version: string; versions: WorkspaceVersions }> {
  await tx
    .insert(workspaceSettings)
    .values({
      key: WORKSPACE_VERSIONS_KEY,
      value: DEFAULT_WORKSPACE_VERSIONS as unknown as Record<string, unknown>,
      updatedBy: actorEmail,
      updatedAt: new Date(),
    })
    .onConflictDoNothing({ target: workspaceSettings.key });

  await tx.execute(
    sql`SELECT 1 FROM workspace_settings WHERE key = ${WORKSPACE_VERSIONS_KEY} FOR UPDATE`,
  );

  const rows = await tx
    .select()
    .from(workspaceSettings)
    .where(eq(workspaceSettings.key, WORKSPACE_VERSIONS_KEY))
    .limit(1);

  const cur = normalizeVersions(rows[0]?.value);

  if (expected?.version) {
    const serverVer = cur[expected.domain] || 'v0';
    if (serverVer !== expected.version) {
      throw new ConflictDbError(
        expected.domain,
        serverVer,
        cur.updatedBy[expected.domain] || '',
      );
    }
  }

  const nextVer = `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const next: WorkspaceVersions = {
    ...cur,
    updatedBy: { ...cur.updatedBy },
  };
  for (const d of domains) {
    next[d] = nextVer;
    next.updatedBy[d] = actorEmail;
  }

  await tx
    .update(workspaceSettings)
    .set({
      value: next as unknown as Record<string, unknown>,
      updatedBy: actorEmail,
      updatedAt: new Date(),
    })
    .where(eq(workspaceSettings.key, WORKSPACE_VERSIONS_KEY));

  return { version: nextVer, versions: next };
}

export async function getWorkspaceVersionsFromDb(): Promise<WorkspaceVersions> {
  try {
    const val = await getSetting<WorkspaceVersions>(WORKSPACE_VERSIONS_KEY);
    return normalizeVersions(val);
  } catch (error) {
    console.error('Database query failed in getWorkspaceVersionsFromDb:', error);
    throw new Error('Unable to read workspace versions.', { cause: error });
  }
}

export const DEFAULT_REPORT_PREFS: ReportVendingPrefs = {
  productOverrides: {},
  keywordRules: [],
  monthlyExpenses: {},
};

export interface DbUserRow {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: RoleId;
  active: boolean;
  lastLogin: Date | null;
  createdAt: Date;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string,
): Promise<DbUserRow> {
  try {
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);

    if (existing.length > 0) {
      let effectiveRole = existing[0].role as RoleId;
      // Seamless upgrade: if this workspace predates superadmin and has no superadmin yet,
      // promote the earliest active admin account on sign-in.
      if (effectiveRole === 'admin') {
        const superRows = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.role, 'superadmin'))
          .limit(1);
        if (superRows.length === 0) {
          const firstAdmin = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.role, 'admin'))
            .orderBy(asc(users.id))
            .limit(1);
          if (firstAdmin[0]?.id === existing[0].id) {
            effectiveRole = 'superadmin';
          }
        }
      }
      const updated = await db
        .update(users)
        .set({
          email: email || existing[0].email,
          role: effectiveRole,
          lastLogin: new Date(),
        })
        .where(eq(users.uid, uid))
        .returning();
      return {
        ...updated[0],
        role: updated[0].role as RoleId,
      };
    }

    // First user in the workspace automatically becomes Super Admin; new users start as view-only Guest until approved
    const anyUsers = await db.select({ id: users.id }).from(users).limit(1);
    const assignedRole: RoleId = anyUsers.length === 0 ? 'superadmin' : 'guest';
    const cleanName =
      (displayName || '').trim() ||
      (email ? email.split('@')[0] : 'Workspace User');

    const inserted = await db
      .insert(users)
      .values({
        uid,
        email: email || `${uid}@user.local`,
        name: cleanName,
        role: assignedRole,
        active: true,
        lastLogin: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email || `${uid}@user.local`,
          lastLogin: new Date(),
        },
      })
      .returning();

    return {
      ...inserted[0],
      role: inserted[0].role as RoleId,
    };
  } catch (error) {
    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Unable to load user profile.', { cause: error });
  }
}

export async function listUsers(): Promise<DbUserRow[]> {
  try {
    const rows = await db.select().from(users).orderBy(asc(users.id));
    return rows.map((r) => ({ ...r, role: r.role as RoleId }));
  } catch (error) {
    console.error('Database query failed in listUsers:', error);
    throw new Error('Unable to load workspace users.', { cause: error });
  }
}

export async function updateUserByUid(
  uid: string,
  patch: { role?: RoleId; active?: boolean; name?: string },
): Promise<DbUserRow | null> {
  try {
    const updated = await db
      .update(users)
      .set(patch)
      .where(eq(users.uid, uid))
      .returning();
    if (!updated.length) return null;
    return { ...updated[0], role: updated[0].role as RoleId };
  } catch (error) {
    console.error('Database query failed in updateUserByUid:', error);
    throw new Error('Unable to update user record.', { cause: error });
  }
}

export async function deleteUserByUid(uid: string): Promise<boolean> {
  try {
    const deleted = await db
      .delete(users)
      .where(eq(users.uid, uid))
      .returning({ id: users.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database query failed in deleteUserByUid:', error);
    throw new Error('Unable to remove user record.', { cause: error });
  }
}

export async function getSetting<T>(key: string): Promise<T | null> {
  try {
    const rows = await db
      .select()
      .from(workspaceSettings)
      .where(eq(workspaceSettings.key, key))
      .limit(1);
    return rows.length ? (rows[0].value as T) : null;
  } catch (error) {
    console.error('Database query failed in getSetting:', error);
    throw new Error('Unable to read workspace settings.', { cause: error });
  }
}

export async function setSetting<T>(
  key: string,
  value: T,
  updatedBy: string,
): Promise<void> {
  try {
    await db
      .insert(workspaceSettings)
      .values({
        key,
        value: value as Record<string, unknown>,
        updatedBy,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: workspaceSettings.key,
        set: {
          value: value as Record<string, unknown>,
          updatedBy,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    console.error('Database query failed in setSetting:', error);
    throw new Error('Unable to save workspace settings.', { cause: error });
  }
}

export async function setSettingVersioned<T>(
  key: string,
  value: T,
  updatedBy: string,
  domain: VersionDomain,
  expectedVersion?: string,
): Promise<{ version: string; versions: WorkspaceVersions }> {
  try {
    return await db.transaction(async (tx) => {
      const bumped = await bumpVersionsInTx(tx, [domain], updatedBy, {
        domain,
        version: expectedVersion,
      });
      await tx
        .insert(workspaceSettings)
        .values({
          key,
          value: value as Record<string, unknown>,
          updatedBy,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: workspaceSettings.key,
          set: {
            value: value as Record<string, unknown>,
            updatedBy,
            updatedAt: new Date(),
          },
        });
      return bumped;
    });
  } catch (error) {
    if (error instanceof ConflictDbError) throw error;
    console.error('Database query failed in setSettingVersioned:', error);
    throw new Error('Unable to save workspace settings.', { cause: error });
  }
}

export async function getAllWorkspaceBootstrap(defaultConfig: AppConfig, defaultRbac: RbacMatrix) {
  try {
    const rows = await db.select().from(workspaceSettings);
    const map = new Map<string, unknown>();
    rows.forEach((r) => map.set(r.key, r.value));

    const storedCfg = (map.get('app_config') as Partial<AppConfig> | undefined) || {};
    const config: AppConfig = {
      ...defaultConfig,
      ...storedCfg,
      appName:
        typeof storedCfg.appName === 'string' && storedCfg.appName.trim()
          ? storedCfg.appName.trim().slice(0, 80)
          : defaultConfig.appName,
    };

    const storedRbac = (map.get('rbac_matrix') as Partial<RbacMatrix> | undefined) || {};
    const rbac: RbacMatrix = structuredClone(defaultRbac);
    (Object.keys(defaultRbac) as RoleId[]).forEach((role) => {
      if (storedRbac[role]) {
        rbac[role] = { ...defaultRbac[role], ...storedRbac[role] };
      }
    });
    // Guarantee Super Admin always retains all permissions
    (Object.keys(defaultRbac.superadmin) as Array<keyof typeof defaultRbac.superadmin>).forEach((p) => {
      rbac.superadmin[p] = true;
    });

    const storedRaci = (map.get('raci_matrix') as Partial<RaciMatrix> | undefined) || {};
    const raci: RaciMatrix = structuredClone(DEFAULT_RACI);
    const validRaci = new Set<RaciCode>(['A', 'R', 'C', 'I', '-']);
    (Object.keys(DEFAULT_RACI) as RaciModuleId[]).forEach((modId) => {
      const row = storedRaci[modId];
      if (row && typeof row === 'object') {
        (Object.keys(DEFAULT_RACI[modId]) as RoleId[]).forEach((role) => {
          const val = row[role];
          if (val && validRaci.has(val)) {
            raci[modId][role] = val;
          }
        });
      }
      raci[modId].superadmin = 'A';
    });

    const logoObj = map.get('workspace_logo') as { dataUrl?: string } | undefined;
    const logoSrc = typeof logoObj?.dataUrl === 'string' ? logoObj.dataUrl : '';

    const rawReportPrefs = map.get('report_vending_prefs') as Partial<ReportVendingPrefs> | undefined;
    const normalizedOverrides: ReportVendingPrefs['productOverrides'] = {};
    if (
      rawReportPrefs?.productOverrides &&
      typeof rawReportPrefs.productOverrides === 'object' &&
      !Array.isArray(rawReportPrefs.productOverrides)
    ) {
      for (const [k, v] of Object.entries(rawReportPrefs.productOverrides)) {
        if (!v || typeof v !== 'object') continue;
        normalizedOverrides[k] = normalizeCategorySelection(
          (v as { group?: string }).group,
          (v as { subCategory?: string }).subCategory,
        );
      }
    }
    const normalizedRules: ReportVendingPrefs['keywordRules'] = Array.isArray(
      rawReportPrefs?.keywordRules,
    )
      ? rawReportPrefs.keywordRules.map((rule) => {
          const sel = normalizeCategorySelection(rule.group, rule.subCategory);
          return {
            ...rule,
            group: sel.group,
            subCategory: sel.subCategory,
          };
        })
      : [];

    const reportPrefs: ReportVendingPrefs = {
      productOverrides: normalizedOverrides,
      keywordRules: normalizedRules,
      monthlyExpenses:
        rawReportPrefs?.monthlyExpenses &&
        typeof rawReportPrefs.monthlyExpenses === 'object' &&
        !Array.isArray(rawReportPrefs.monthlyExpenses)
          ? rawReportPrefs.monthlyExpenses
          : {},
    };

    const rawDismissedLegacy = map.get('legacy_import_dismissed');
    const dismissedLegacyKeys: string[] = Array.isArray(rawDismissedLegacy)
      ? Array.from(
          new Set(
            rawDismissedLegacy
              .map((k) => String(k || '').trim().toUpperCase())
              .filter(Boolean),
          ),
        ).slice(0, 10000)
      : [];

    const rawPosTemplates = map.get('pos_templates');
    const posTemplates: PosTemplate[] = Array.isArray(rawPosTemplates)
      ? (rawPosTemplates as PosTemplate[])
      : [];

    const rawDailySettlements = map.get('daily_settlements');
    const dailySettlements: DailyZReadSettlement[] = Array.isArray(rawDailySettlements)
      ? (rawDailySettlements as DailyZReadSettlement[])
      : [];

    const versions = normalizeVersions(map.get(WORKSPACE_VERSIONS_KEY));

    return {
      config,
      rbac,
      raci,
      logoSrc,
      reportPrefs,
      dismissedLegacyKeys,
      posTemplates,
      dailySettlements,
      versions,
    };
  } catch (error) {
    console.error('Database query failed in getAllWorkspaceBootstrap:', error);
    throw new Error('Unable to load workspace configuration.', { cause: error });
  }
}

export async function listAuditEntries(limitCount = 500): Promise<AuditEntry[]> {
  try {
    const rows = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.id))
      .limit(limitCount);
    return rows.map((r) => ({
      id: String(r.id),
      ts: r.createdAt.toISOString(),
      user: r.userEmail,
      role: r.role,
      category: r.category as AuditCategory,
      action: r.action,
      status: r.status as AuditStatus,
      detail: r.detail,
    }));
  } catch (error) {
    console.error('Database query failed in listAuditEntries:', error);
    throw new Error('Unable to load audit log.', { cause: error });
  }
}

export async function insertAuditEntry(entry: {
  userUid?: string | null;
  userEmail: string;
  role: string;
  category: AuditCategory;
  action: string;
  status: AuditStatus;
  detail: string;
}): Promise<AuditEntry> {
  try {
    const inserted = await db
      .insert(auditLogs)
      .values({
        userUid: entry.userUid || null,
        userEmail: entry.userEmail,
        role: entry.role,
        category: entry.category,
        action: entry.action,
        status: entry.status,
        detail: entry.detail,
      })
      .returning();
    const r = inserted[0];
    return {
      id: String(r.id),
      ts: r.createdAt.toISOString(),
      user: r.userEmail,
      role: r.role,
      category: r.category as AuditCategory,
      action: r.action,
      status: r.status as AuditStatus,
      detail: r.detail,
    };
  } catch (error) {
    console.error('Database query failed in insertAuditEntry:', error);
    throw new Error('Unable to record audit event.', { cause: error });
  }
}

export async function clearAuditEntries(): Promise<void> {
  try {
    await db.delete(auditLogs);
  } catch (error) {
    console.error('Database query failed in clearAuditEntries:', error);
    throw new Error('Unable to clear audit log.', { cause: error });
  }
}

export async function listReceiptsFromDb(): Promise<Omit<ReceiptRecord, 'blobs' | 'full'>[]> {
  try {
    const rows = await db
      .select()
      .from(receiptRecords)
      .orderBy(asc(receiptRecords.clientId));
    return rows.map((r) => ({
      id: r.clientId,
      name: r.name,
      sig: r.sig,
      status: r.status as ReceiptRecord['status'],
      error: r.error,
      thumb: r.thumb,
      d: r.header as ReceiptRecord['d'],
      items: r.items as ReceiptRecord['items'],
    }));
  } catch (error) {
    console.error('Database query failed in listReceiptsFromDb:', error);
    throw new Error('Unable to load receipts.', { cause: error });
  }
}

export async function replaceReceiptsInDb(
  rows: Array<{
    id: number;
    name: string;
    sig: string;
    status: string;
    error: string;
    thumb: string;
    d: ReceiptRecord['d'];
    items: ReceiptRecord['items'];
  }>,
  actorUid: string,
  actorEmail = actorUid,
  expectedVersion?: string,
): Promise<{ version: string }> {
  try {
    return await db.transaction(async (tx) => {
      const { version } = await bumpVersionsInTx(tx, ['receipts'], actorEmail, {
        domain: 'receipts',
        version: expectedVersion,
      });
      await tx.delete(receiptRecords);
      if (rows.length > 0) {
        await tx.insert(receiptRecords).values(
          rows.map((r) => ({
            clientId: r.id,
            sig: r.sig || `manual_${r.id}`,
            name: r.name,
            status: r.status,
            error: r.error || '',
            thumb: r.thumb || '',
            header: r.d as unknown as Record<string, unknown>,
            items: r.items as unknown as Record<string, unknown>,
            createdByUid: actorUid,
          })),
        );
      }
      return { version };
    });
  } catch (error) {
    if (error instanceof ConflictDbError) throw error;
    console.error('Database query failed in replaceReceiptsInDb:', error);
    throw new Error('Unable to save receipts.', { cause: error });
  }
}

export async function listStatementsFromDb(): Promise<BankStatementResult[]> {
  try {
    const rows = await db
      .select()
      .from(bankStatements)
      .orderBy(asc(bankStatements.id));
    return rows.map((r) => {
      const meta = r.meta as BankStatementResult['meta'];
      const txns = (r.txns as Array<Record<string, unknown>>).map((t) => ({
        ...t,
        date: new Date(String(t.date)),
      })) as BankStatementResult['txns'];
      return {
        sig: r.sig,
        bank: r.bank,
        name: r.name,
        created: r.createdIso ? new Date(r.createdIso) : null,
        createdSource: r.createdSource,
        meta: {
          ...meta,
          printedDate: meta.printedDate ? new Date(String(meta.printedDate)) : null,
        },
        txns,
        validation: r.validation as BankStatementResult['validation'],
        carry: (r.carry as BankStatementResult['carry']) || null,
      };
    });
  } catch (error) {
    console.error('Database query failed in listStatementsFromDb:', error);
    throw new Error('Unable to load bank statements.', { cause: error });
  }
}

export async function replaceStatementsInDb(
  rows: BankStatementResult[],
  actorUid: string,
  actorEmail = actorUid,
  expectedVersion?: string,
): Promise<{ version: string }> {
  try {
    return await db.transaction(async (tx) => {
      const { version } = await bumpVersionsInTx(tx, ['statements'], actorEmail, {
        domain: 'statements',
        version: expectedVersion,
      });
      await tx.delete(bankStatements);
      if (rows.length > 0) {
        await tx.insert(bankStatements).values(
          rows.map((r) => ({
            sig: r.sig,
            bank: r.bank,
            name: r.name,
            createdIso: r.created ? new Date(r.created).toISOString() : null,
            createdSource: r.createdSource || '',
            meta: r.meta as unknown as Record<string, unknown>,
            txns: r.txns as unknown as Record<string, unknown>,
            validation: r.validation as unknown as Record<string, unknown>,
            carry: r.carry as unknown as Record<string, unknown> | null,
            createdByUid: actorUid,
          })),
        );
      }
      return { version };
    });
  } catch (error) {
    if (error instanceof ConflictDbError) throw error;
    console.error('Database query failed in replaceStatementsInDb:', error);
    throw new Error('Unable to save bank statements.', { cause: error });
  }
}

export async function getVendingWorkspaceFromDb(): Promise<VendingWorkspaceData> {
  try {
    const rows = await db
      .select()
      .from(vendingWorkspaces)
      .where(eq(vendingWorkspaces.id, 'default'))
      .limit(1);
    if (!rows.length) {
      return {
        sales: [],
        filePurchases: [],
        mappings: {},
        stockEdits: {},
        posImportBatches: [],
      };
    }
    const row = rows[0];
    return {
      sales: Array.isArray(row.sales) ? (row.sales as VendingWorkspaceData['sales']) : [],
      filePurchases: Array.isArray(row.filePurchases)
        ? (row.filePurchases as VendingWorkspaceData['filePurchases'])
        : [],
      mappings:
        row.mappings && typeof row.mappings === 'object' && !Array.isArray(row.mappings)
          ? (row.mappings as VendingWorkspaceData['mappings'])
          : {},
      stockEdits:
        row.stockEdits && typeof row.stockEdits === 'object' && !Array.isArray(row.stockEdits)
          ? (row.stockEdits as VendingWorkspaceData['stockEdits'])
          : {},
      posImportBatches: Array.isArray(row.posImportBatches)
        ? (row.posImportBatches as PosImportBatch[])
        : [],
    };
  } catch (error) {
    console.error('Database query failed in getVendingWorkspaceFromDb:', error);
    throw new Error('Unable to load POS sales workspace.', { cause: error });
  }
}

export async function saveVendingWorkspaceInDb(
  data: VendingWorkspaceData,
  actorUid: string,
  actorEmail = actorUid,
  expectedVersion?: string,
): Promise<{ version: string }> {
  try {
    const batches = Array.isArray(data.posImportBatches) ? data.posImportBatches : [];
    return await db.transaction(async (tx) => {
      const { version } = await bumpVersionsInTx(tx, ['vending'], actorEmail, {
        domain: 'vending',
        version: expectedVersion,
      });
      await tx
        .insert(vendingWorkspaces)
        .values({
          id: 'default',
          sales: data.sales as unknown as Record<string, unknown>,
          filePurchases: data.filePurchases as unknown as Record<string, unknown>,
          mappings: data.mappings as unknown as Record<string, unknown>,
          stockEdits: data.stockEdits as unknown as Record<string, unknown>,
          posImportBatches: batches as unknown as Record<string, unknown>,
          updatedByUid: actorUid,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: vendingWorkspaces.id,
          set: {
            sales: data.sales as unknown as Record<string, unknown>,
            filePurchases: data.filePurchases as unknown as Record<string, unknown>,
            mappings: data.mappings as unknown as Record<string, unknown>,
            stockEdits: data.stockEdits as unknown as Record<string, unknown>,
            posImportBatches: batches as unknown as Record<string, unknown>,
            updatedByUid: actorUid,
            updatedAt: new Date(),
          },
        });
      return { version };
    });
  } catch (error) {
    if (error instanceof ConflictDbError) throw error;
    console.error('Database query failed in saveVendingWorkspaceInDb:', error);
    throw new Error('Unable to save POS sales workspace.', { cause: error });
  }
}

function hydrateArchivedStatements(raw: unknown): BankStatementResult[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const r = item as BankStatementResult;
    const txns = (Array.isArray(r.txns) ? r.txns : []).map((t) => ({
      ...t,
      date: new Date(String(t.date)),
    }));
    return {
      ...r,
      created: r.created ? new Date(String(r.created)) : null,
      meta: {
        ...r.meta,
        printedDate: r.meta?.printedDate ? new Date(String(r.meta.printedDate)) : null,
      },
      txns,
    };
  });
}

function collectDateBounds(
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
  statements: BankStatementResult[],
  vending: VendingWorkspaceData,
): { periodStart: string; periodEnd: string } {
  const dates: string[] = [];
  receipts.forEach((r) => {
    if (r.d?.date && /^\d{4}-\d{2}-\d{2}$/.test(r.d.date)) dates.push(r.d.date);
  });
  statements.forEach((s) => {
    (s.txns || []).forEach((t) => {
      const dt = new Date(t.date);
      if (!Number.isNaN(dt.getTime())) {
        dates.push(dt.toISOString().slice(0, 10));
      }
    });
  });
  (vending.sales || []).forEach((s) => {
    if (s.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(s.dateIso)) dates.push(s.dateIso);
  });
  dates.sort();
  return {
    periodStart: dates[0] || '',
    periodEnd: dates[dates.length - 1] || '',
  };
}

export async function listWorkspaceArchives(): Promise<WorkspaceArchiveRecord[]> {
  try {
    const rows = await db
      .select()
      .from(workspaceArchives)
      .orderBy(desc(workspaceArchives.id));
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      receiptsCount: row.receiptsCount,
      statementsCount: row.statementsCount,
      salesCount: row.salesCount,
      receipts: Array.isArray(row.receipts)
        ? (row.receipts as Array<Omit<ReceiptRecord, 'blobs' | 'full'>>)
        : [],
      statements: hydrateArchivedStatements(row.statements),
      vending:
        row.vending && typeof row.vending === 'object' && !Array.isArray(row.vending)
          ? (row.vending as VendingWorkspaceData)
          : { sales: [], filePurchases: [], mappings: {}, stockEdits: {} },
      archivedByEmail: row.archivedByEmail,
      archivedAt: row.archivedAt.toISOString(),
    }));
  } catch (error) {
    console.error('Database query failed in listWorkspaceArchives:', error);
    throw new Error('Unable to load archived reports.', { cause: error });
  }
}

export async function createWorkspaceArchiveAndReset(params: {
  label?: string;
  resetActive: boolean;
  carryForwardStock?: boolean;
  actorUid: string;
  actorEmail: string;
}): Promise<{
  archive: WorkspaceArchiveRecord;
  nextVending: VendingWorkspaceData;
  carriedSkuCount: number;
  carriedTotalUnits: number;
  versions?: WorkspaceVersions;
}> {
  try {
    const [receipts, statements, vending, catalogProducts] = await Promise.all([
      listReceiptsFromDb(),
      listStatementsFromDb(),
      getVendingWorkspaceFromDb(),
      listProductsFromDb(),
    ]);

    const totalItems =
      receipts.length +
      statements.length +
      vending.sales.length +
      Object.keys(vending.stockEdits || {}).length;
    if (totalItems === 0) {
      throw new Error('Workspace is already empty — nothing to archive.');
    }

    const { periodStart, periodEnd } = collectDateBounds(receipts, statements, vending);
    const defaultLabel =
      periodStart && periodEnd
        ? periodStart === periodEnd
          ? `Batch ${periodStart}`
          : `Batch ${periodStart} to ${periodEnd}`
        : `Batch ${new Date().toISOString().slice(0, 10)}`;
    const cleanLabel = (params.label || '').trim() || defaultLabel;

    const shouldCarry = params.carryForwardStock !== false;
    const carried = params.resetActive
      ? shouldCarry
        ? buildCarryForwardVendingState({
            receipts,
            filePurchases: vending.filePurchases,
            sales: vending.sales,
            mappings: vending.mappings,
            stockEdits: vending.stockEdits,
            products: catalogProducts,
          })
        : {
            vending: {
              sales: [],
              filePurchases: [],
              mappings: {},
              stockEdits: {},
            },
            carriedSkuCount: 0,
            carriedTotalUnits: 0,
          }
      : {
          vending,
          carriedSkuCount: 0,
          carriedTotalUnits: 0,
        };

    const txResult = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(workspaceArchives)
        .values({
          label: cleanLabel,
          periodStart,
          periodEnd,
          receiptsCount: receipts.length,
          statementsCount: statements.length,
          salesCount: vending.sales.length,
          receipts: receipts as unknown as Record<string, unknown>,
          statements: statements as unknown as Record<string, unknown>,
          vending: vending as unknown as Record<string, unknown>,
          archivedByUid: params.actorUid,
          archivedByEmail: params.actorEmail,
        })
        .returning();

      let nextVersions: WorkspaceVersions | undefined;
      if (params.resetActive) {
        await tx.delete(receiptRecords);
        await tx.delete(bankStatements);
        await tx
          .insert(vendingWorkspaces)
          .values({
            id: 'default',
            sales: carried.vending.sales as unknown as Record<string, unknown>,
            filePurchases: carried.vending.filePurchases as unknown as Record<string, unknown>,
            mappings: carried.vending.mappings as unknown as Record<string, unknown>,
            stockEdits: carried.vending.stockEdits as unknown as Record<string, unknown>,
            posImportBatches: [] as unknown as Record<string, unknown>,
            updatedByUid: params.actorUid,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: vendingWorkspaces.id,
            set: {
              sales: carried.vending.sales as unknown as Record<string, unknown>,
              filePurchases: carried.vending.filePurchases as unknown as Record<string, unknown>,
              mappings: carried.vending.mappings as unknown as Record<string, unknown>,
              stockEdits: carried.vending.stockEdits as unknown as Record<string, unknown>,
              posImportBatches: [] as unknown as Record<string, unknown>,
              updatedByUid: params.actorUid,
              updatedAt: new Date(),
            },
          });
        const bumped = await bumpVersionsInTx(
          tx,
          ['receipts', 'statements', 'vending'],
          params.actorEmail,
        );
        nextVersions = bumped.versions;
      }
      return { row, nextVersions };
    });

    const inserted = txResult.row;
    return {
      archive: {
        id: inserted.id,
        label: inserted.label,
        periodStart: inserted.periodStart,
        periodEnd: inserted.periodEnd,
        receiptsCount: inserted.receiptsCount,
        statementsCount: inserted.statementsCount,
        salesCount: inserted.salesCount,
        receipts,
        statements: hydrateArchivedStatements(inserted.statements),
        vending,
        archivedByEmail: inserted.archivedByEmail,
        archivedAt: inserted.archivedAt.toISOString(),
      },
      nextVending: carried.vending,
      carriedSkuCount: carried.carriedSkuCount,
      carriedTotalUnits: carried.carriedTotalUnits,
      versions: txResult.nextVersions,
    };
  } catch (error) {
    console.error('Database query failed in createWorkspaceArchiveAndReset:', error);
    if (error instanceof Error && /Workspace is already empty/.test(error.message)) {
      throw error;
    }
    throw new Error('Unable to archive workspace data.', { cause: error });
  }
}

export async function deleteWorkspaceArchiveById(id: number): Promise<boolean> {
  try {
    const deleted = await db
      .delete(workspaceArchives)
      .where(eq(workspaceArchives.id, id))
      .returning({ id: workspaceArchives.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database query failed in deleteWorkspaceArchiveById:', error);
    throw new Error('Unable to delete archived batch.', { cause: error });
  }
}

export async function resetAllWorkspaceDataInDb(params: {
  actorUid: string;
  includeArchives: boolean;
}): Promise<{
  deletedReceipts: number;
  deletedStatements: number;
  deletedArchives: number;
}> {
  try {
    return await db.transaction(async (tx) => {
      const deletedReceiptsRows = await tx
        .delete(receiptRecords)
        .returning({ id: receiptRecords.id });
      const deletedStatementsRows = await tx
        .delete(bankStatements)
        .returning({ id: bankStatements.id });

      let deletedArchivesCount = 0;
      if (params.includeArchives) {
        const deletedArchiveRows = await tx
          .delete(workspaceArchives)
          .returning({ id: workspaceArchives.id });
        deletedArchivesCount = deletedArchiveRows.length;
      }

      await tx
        .insert(vendingWorkspaces)
        .values({
          id: 'default',
          sales: [] as unknown as Record<string, unknown>,
          filePurchases: [] as unknown as Record<string, unknown>,
          mappings: {} as unknown as Record<string, unknown>,
          stockEdits: {} as unknown as Record<string, unknown>,
          posImportBatches: [] as unknown as Record<string, unknown>,
          updatedByUid: params.actorUid,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: vendingWorkspaces.id,
          set: {
            sales: [] as unknown as Record<string, unknown>,
            filePurchases: [] as unknown as Record<string, unknown>,
            mappings: {} as unknown as Record<string, unknown>,
            stockEdits: {} as unknown as Record<string, unknown>,
            posImportBatches: [] as unknown as Record<string, unknown>,
            updatedByUid: params.actorUid,
            updatedAt: new Date(),
          },
        });

      await tx
        .insert(workspaceSettings)
        .values({
          key: 'daily_settlements',
          value: [] as unknown as Record<string, unknown>,
          updatedBy: params.actorUid,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: workspaceSettings.key,
          set: {
            value: [] as unknown as Record<string, unknown>,
            updatedBy: params.actorUid,
            updatedAt: new Date(),
          },
        });

      await bumpVersionsInTx(
        tx,
        ['receipts', 'statements', 'vending', 'settlements'],
        params.actorUid,
      );

      return {
        deletedReceipts: deletedReceiptsRows.length,
        deletedStatements: deletedStatementsRows.length,
        deletedArchives: deletedArchivesCount,
      };
    });
  } catch (error) {
    console.error('Database query failed in resetAllWorkspaceDataInDb:', error);
    throw new Error('Unable to reset workspace data.', { cause: error });
  }
}

export async function clearWorkspaceMonthInDb(params: {
  month: string;
  clearReceipts: boolean;
  clearStatements: boolean;
  clearSales: boolean;
  actorUid: string;
}): Promise<{
  deletedReceipts: number;
  deletedStatements: number;
  deletedStatementTxns: number;
  deletedSales: number;
}> {
  const { month, clearReceipts, clearStatements, clearSales, actorUid } = params;
  try {
    return await db.transaction(async (tx) => {
      let deletedReceipts = 0;
      if (clearReceipts) {
        const rows = await tx
          .select({ id: receiptRecords.id, header: receiptRecords.header })
          .from(receiptRecords);
        const idsToDelete = rows
          .filter((r) => {
            const d = String((r.header as { date?: string } | null)?.date || '').trim();
            return d.slice(0, 7) === month;
          })
          .map((r) => r.id);
        if (idsToDelete.length > 0) {
          const deleted = await tx
            .delete(receiptRecords)
            .where(inArray(receiptRecords.id, idsToDelete))
            .returning({ id: receiptRecords.id });
          deletedReceipts = deleted.length;
        }
      }

      let deletedStatements = 0;
      let deletedStatementTxns = 0;
      if (clearStatements) {
        const stRows = await tx
          .select({ id: bankStatements.id, txns: bankStatements.txns })
          .from(bankStatements);
        for (const st of stRows) {
          const txns = Array.isArray(st.txns) ? (st.txns as Array<Record<string, unknown>>) : [];
          const keptTxns = txns.filter((t) => {
            const dt = new Date(String(t?.date || ''));
            if (Number.isNaN(dt.getTime())) return true;
            return dt.toISOString().slice(0, 7) !== month;
          });
          const removedHere = txns.length - keptTxns.length;
          if (removedHere > 0) {
            deletedStatementTxns += removedHere;
            if (keptTxns.length === 0) {
              await tx.delete(bankStatements).where(eq(bankStatements.id, st.id));
              deletedStatements += 1;
            } else {
              await tx
                .update(bankStatements)
                .set({ txns: keptTxns as unknown as Record<string, unknown> })
                .where(eq(bankStatements.id, st.id));
            }
          }
        }
      }

      let deletedSales = 0;
      if (clearSales) {
        const vwRows = await tx
          .select()
          .from(vendingWorkspaces)
          .where(eq(vendingWorkspaces.id, 'default'))
          .limit(1);
        if (vwRows.length > 0) {
          const row = vwRows[0];
          const curSales = Array.isArray(row.sales)
            ? (row.sales as Array<{ dateIso?: string; importBatchId?: string }>)
            : [];
          const keptSales = curSales.filter(
            (s) => !String(s?.dateIso || '').startsWith(month),
          );
          deletedSales = curSales.length - keptSales.length;
          if (deletedSales > 0) {
            const keptBatchIds = new Set(
              keptSales.map((s) => s.importBatchId).filter(Boolean) as string[],
            );
            const curBatches = Array.isArray(row.posImportBatches)
              ? (row.posImportBatches as PosImportBatch[])
              : [];
            const keptBatches = curBatches.filter(
              (b) => keptBatchIds.has(b.id) || (b.dateMin && !b.dateMin.startsWith(month)),
            );
            await tx
              .update(vendingWorkspaces)
              .set({
                sales: keptSales as unknown as Record<string, unknown>,
                posImportBatches: keptBatches as unknown as Record<string, unknown>,
                updatedByUid: actorUid,
                updatedAt: new Date(),
              })
              .where(eq(vendingWorkspaces.id, 'default'));
          }
        }

        const settlementRows = await tx
          .select()
          .from(workspaceSettings)
          .where(eq(workspaceSettings.key, 'daily_settlements'))
          .limit(1);
        if (settlementRows.length > 0 && Array.isArray(settlementRows[0].value)) {
          const curSettlements = settlementRows[0].value as DailyZReadSettlement[];
          const keptSettlements = curSettlements.filter(
            (s) => !String(s?.dateIso || '').startsWith(month),
          );
          if (keptSettlements.length !== curSettlements.length) {
            await tx
              .update(workspaceSettings)
              .set({
                value: keptSettlements as unknown as Record<string, unknown>,
                updatedBy: actorUid,
                updatedAt: new Date(),
              })
              .where(eq(workspaceSettings.key, 'daily_settlements'));
          }
        }
      }

      const clearedDomains: VersionDomain[] = [];
      if (deletedReceipts > 0) clearedDomains.push('receipts');
      if (deletedStatements > 0 || deletedStatementTxns > 0) clearedDomains.push('statements');
      if (clearSales) clearedDomains.push('vending', 'settlements');
      if (clearedDomains.length > 0) {
        await bumpVersionsInTx(tx, clearedDomains, actorUid);
      }

      return {
        deletedReceipts,
        deletedStatements,
        deletedStatementTxns,
        deletedSales,
      };
    });
  } catch (error) {
    console.error('Database query failed in clearWorkspaceMonthInDb:', error);
    throw new Error('Unable to clear data for selected month.', { cause: error });
  }
}

// ===== Master Product Catalog Repository =====

function rowToCatalogProduct(r: typeof productCatalog.$inferSelect): CatalogProduct {
  const cat = normalizeCategorySelection(r.categoryGroup, r.subCategory);
  return {
    id: r.id,
    skuCode: r.skuCode || '',
    name: r.name,
    sizeLabel: r.sizeLabel || 'Standard',
    brand: r.brand || '',
    categoryGroup: cat.group,
    subCategory: cat.subCategory,
    uom: normalizeUom(r.uom),
    defaultPack: r.defaultPack ?? null,
    sellingPrice: r.sellingPrice ?? null,
    costPrice: r.costPrice ?? null,
    minStock: typeof r.minStock === 'number' && Number.isFinite(r.minStock) ? r.minStock : 5,
    barcode: r.barcode || '',
    supplierAliases: Array.isArray(r.supplierAliases)
      ? (r.supplierAliases as string[]).map((s) => String(s || '').trim()).filter(Boolean)
      : [],
    vendingAliases: Array.isArray(r.vendingAliases)
      ? (r.vendingAliases as string[]).map((s) => String(s || '').trim()).filter(Boolean)
      : [],
    active: r.active,
    notes: r.notes || '',
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function normProdKeyDb(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/\s*&\s*/g, '&')
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mergeAliasLists(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of [...a, ...b]) {
    const clean = String(s || '').trim();
    const k = normProdKeyDb(clean);
    if (clean && k && !seen.has(k)) {
      seen.add(k);
      out.push(clean);
    }
  }
  return out;
}

export async function listProductsFromDb(): Promise<CatalogProduct[]> {
  try {
    const rows = await db
      .select()
      .from(productCatalog)
      .orderBy(asc(productCatalog.name), asc(productCatalog.sizeLabel), asc(productCatalog.id));
    return rows.map(rowToCatalogProduct);
  } catch (error) {
    console.error('Database query failed in listProductsFromDb:', error);
    throw new Error('Unable to load master products.', { cause: error });
  }
}

export async function createProductInDb(
  input: CatalogProductInput,
  actorUid: string,
): Promise<CatalogProduct> {
  try {
    const cat = normalizeCategorySelection(input.categoryGroup, input.subCategory);
    const [inserted] = await db
      .insert(productCatalog)
      .values({
        skuCode: (input.skuCode || '').trim(),
        name: input.name.trim(),
        sizeLabel: (input.sizeLabel || 'Standard').trim() || 'Standard',
        brand: (input.brand || '').trim(),
        categoryGroup: cat.group,
        subCategory: cat.subCategory,
        uom: normalizeUom(input.uom),
        defaultPack: input.defaultPack ?? null,
        sellingPrice: input.sellingPrice ?? null,
        costPrice: input.costPrice ?? null,
        minStock: typeof input.minStock === 'number' && Number.isFinite(input.minStock) ? input.minStock : 5,
        barcode: (input.barcode || '').trim(),
        supplierAliases: (input.supplierAliases || []) as unknown as Record<string, unknown>,
        vendingAliases: (input.vendingAliases || []) as unknown as Record<string, unknown>,
        active: input.active !== false,
        notes: (input.notes || '').trim(),
        updatedByUid: actorUid,
      })
      .returning();
    return rowToCatalogProduct(inserted);
  } catch (error) {
    console.error('Database query failed in createProductInDb:', error);
    throw new Error('Unable to create catalog product.', { cause: error });
  }
}

export async function updateProductInDb(
  id: number,
  input: Partial<CatalogProductInput>,
  actorUid: string,
): Promise<CatalogProduct | null> {
  try {
    const patch: Partial<typeof productCatalog.$inferInsert> = {
      updatedByUid: actorUid,
      updatedAt: new Date(),
    };
    if (input.skuCode !== undefined) patch.skuCode = input.skuCode.trim();
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.sizeLabel !== undefined) patch.sizeLabel = input.sizeLabel.trim() || 'Standard';
    if (input.brand !== undefined) patch.brand = input.brand.trim();
    if (input.categoryGroup !== undefined || input.subCategory !== undefined) {
      const cat = normalizeCategorySelection(input.categoryGroup, input.subCategory);
      patch.categoryGroup = cat.group;
      patch.subCategory = cat.subCategory;
    }
    if (input.uom !== undefined) patch.uom = normalizeUom(input.uom);
    if (input.defaultPack !== undefined) patch.defaultPack = input.defaultPack;
    if (input.sellingPrice !== undefined) patch.sellingPrice = input.sellingPrice;
    if (input.costPrice !== undefined) patch.costPrice = input.costPrice;
    if (input.minStock !== undefined && Number.isFinite(input.minStock)) {
      patch.minStock = input.minStock;
    }
    if (input.barcode !== undefined) patch.barcode = input.barcode.trim();
    if (input.supplierAliases !== undefined) {
      patch.supplierAliases = input.supplierAliases as unknown as Record<string, unknown>;
    }
    if (input.vendingAliases !== undefined) {
      patch.vendingAliases = input.vendingAliases as unknown as Record<string, unknown>;
    }
    if (input.active !== undefined) patch.active = input.active;
    if (input.notes !== undefined) patch.notes = input.notes.trim();

    const [updated] = await db
      .update(productCatalog)
      .set(patch)
      .where(eq(productCatalog.id, id))
      .returning();
    return updated ? rowToCatalogProduct(updated) : null;
  } catch (error) {
    console.error('Database query failed in updateProductInDb:', error);
    throw new Error('Unable to update catalog product.', { cause: error });
  }
}

export async function deleteProductInDb(id: number): Promise<boolean> {
  try {
    const deleted = await db
      .delete(productCatalog)
      .where(eq(productCatalog.id, id))
      .returning({ id: productCatalog.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database query failed in deleteProductInDb:', error);
    throw new Error('Unable to delete catalog product.', { cause: error });
  }
}

export async function bulkImportProductsInDb(
  items: CatalogProductInput[],
  actorUid: string,
): Promise<{
  createdCount: number;
  updatedCount: number;
  products: CatalogProduct[];
}> {
  try {
    return await db.transaction(async (tx) => {
      const existingRows = await tx.select().from(productCatalog);
      const existing = existingRows.map(rowToCatalogProduct);

      const byKey = new Map<string, CatalogProduct>();
      const byBarcode = new Map<string, CatalogProduct>();
      const bySku = new Map<string, CatalogProduct>();
      existing.forEach((p) => {
        byKey.set(`${normProdKeyDb(p.name)}::${normProdKeyDb(p.sizeLabel || 'Standard')}`, p);
        const bc = (p.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (bc.length >= 4) byBarcode.set(bc, p);
        const sku = normProdKeyDb(p.skuCode || '');
        if (sku) bySku.set(sku, p);
      });

      let createdCount = 0;
      let updatedCount = 0;
      const toInsert: Array<typeof productCatalog.$inferInsert> = [];

      for (const item of items) {
        const cleanName = item.name.trim();
        if (!cleanName) continue;
        const sizeLabel = (item.sizeLabel || 'Standard').trim() || 'Standard';
        const key = `${normProdKeyDb(cleanName)}::${normProdKeyDb(sizeLabel)}`;
        const bc = (item.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const sku = normProdKeyDb(item.skuCode || '');
        const match =
          (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
          (sku ? bySku.get(sku) : undefined) ||
          byKey.get(key);
        const cat = normalizeCategorySelection(item.categoryGroup, item.subCategory);

        if (match) {
          const nextSup = mergeAliasLists(match.supplierAliases, item.supplierAliases || []);
          const nextVend = mergeAliasLists(match.vendingAliases, item.vendingAliases || []);
          const nextCat =
            match.categoryGroup !== 'Other'
              ? { group: match.categoryGroup, subCategory: match.subCategory }
              : cat;
          const [upd] = await tx
            .update(productCatalog)
            .set({
              skuCode: match.skuCode || (item.skuCode || '').trim(),
              brand: match.brand || (item.brand || '').trim(),
              uom: item.uom ? normalizeUom(item.uom) : match.uom,
              defaultPack: item.defaultPack ?? match.defaultPack ?? null,
              sellingPrice: item.sellingPrice ?? match.sellingPrice ?? null,
              costPrice: item.costPrice ?? match.costPrice ?? null,
              minStock:
                typeof item.minStock === 'number' && Number.isFinite(item.minStock)
                  ? item.minStock
                  : match.minStock,
              barcode: match.barcode || (item.barcode || '').trim(),
              categoryGroup: nextCat.group,
              subCategory:
                match.subCategory !== 'Uncategorized' ? match.subCategory : nextCat.subCategory,
              supplierAliases: nextSup as unknown as Record<string, unknown>,
              vendingAliases: nextVend as unknown as Record<string, unknown>,
              notes: match.notes || (item.notes || '').trim(),
              updatedByUid: actorUid,
              updatedAt: new Date(),
            })
            .where(eq(productCatalog.id, match.id))
            .returning();
          if (upd) {
            const mapped = rowToCatalogProduct(upd);
            byKey.set(key, mapped);
            if (bc.length >= 4) byBarcode.set(bc, mapped);
            if (sku) bySku.set(sku, mapped);
            updatedCount += 1;
          }
        } else {
          toInsert.push({
            skuCode: (item.skuCode || '').trim(),
            name: cleanName,
            sizeLabel,
            brand: (item.brand || '').trim(),
            categoryGroup: cat.group,
            subCategory: cat.subCategory,
            uom: normalizeUom(item.uom),
            defaultPack: item.defaultPack ?? null,
            sellingPrice: item.sellingPrice ?? null,
            costPrice: item.costPrice ?? null,
            minStock:
              typeof item.minStock === 'number' && Number.isFinite(item.minStock)
                ? item.minStock
                : 5,
            barcode: (item.barcode || '').trim(),
            supplierAliases: mergeAliasLists([], item.supplierAliases || []) as unknown as Record<
              string,
              unknown
            >,
            vendingAliases: mergeAliasLists([], item.vendingAliases || []) as unknown as Record<
              string,
              unknown
            >,
            active: item.active !== false,
            notes: (item.notes || '').trim(),
            updatedByUid: actorUid,
          });
          // Register placeholder key to deduplicate repeated rows within the same import file
          byKey.set(key, {
            id: -1,
            skuCode: (item.skuCode || '').trim(),
            name: cleanName,
            sizeLabel,
            brand: (item.brand || '').trim(),
            categoryGroup: cat.group,
            subCategory: cat.subCategory,
            uom: normalizeUom(item.uom),
            defaultPack: item.defaultPack ?? null,
            sellingPrice: item.sellingPrice ?? null,
            costPrice: item.costPrice ?? null,
            minStock: typeof item.minStock === 'number' ? item.minStock : 5,
            barcode: (item.barcode || '').trim(),
            supplierAliases: [],
            vendingAliases: [],
            active: item.active !== false,
            notes: '',
            createdAt: '',
            updatedAt: '',
          });
        }
      }

      // Batch insert new SKUs in chunks of 250 so 3,000+ SKU imports complete fast
      for (let i = 0; i < toInsert.length; i += 250) {
        const chunk = toInsert.slice(i, i + 250);
        const insertedChunk = await tx.insert(productCatalog).values(chunk).returning();
        createdCount += insertedChunk.length;
      }

      const allRows = await tx
        .select()
        .from(productCatalog)
        .orderBy(asc(productCatalog.name), asc(productCatalog.sizeLabel), asc(productCatalog.id));

      return {
        createdCount,
        updatedCount,
        products: allRows.map(rowToCatalogProduct),
      };
    });
  } catch (error) {
    console.error('Database query failed in bulkImportProductsInDb:', error);
    throw new Error('Unable to import products into catalog.', { cause: error });
  }
}

export async function mergeProductsInDb(params: {
  targetId: number;
  sourceIds: number[];
  actorUid: string;
}): Promise<{
  target: CatalogProduct;
  removedIds: number[];
  updatedReceiptsCount: number;
  products: CatalogProduct[];
}> {
  const { targetId, actorUid } = params;
  const sourceIds = [...new Set(params.sourceIds.filter((id) => id !== targetId))];
  if (sourceIds.length === 0) {
    throw new Error('Select at least one duplicate product to merge.');
  }

  try {
    return await db.transaction(async (tx) => {
      const targetRows = await tx
        .select()
        .from(productCatalog)
        .where(eq(productCatalog.id, targetId))
        .limit(1);
      if (!targetRows.length) {
        throw new Error('Target product not found.');
      }
      const target = rowToCatalogProduct(targetRows[0]);

      const sourceRows = await tx
        .select()
        .from(productCatalog)
        .where(inArray(productCatalog.id, sourceIds));
      if (!sourceRows.length) {
        throw new Error('Selected duplicate products were not found.');
      }
      const sources = sourceRows.map(rowToCatalogProduct);
      const removedIdSet = new Set(sources.map((s) => s.id));

      let mergedSupplierAliases = [...target.supplierAliases];
      let mergedVendingAliases = [...target.vendingAliases];
      let mergedBrand = target.brand;
      let mergedBarcode = target.barcode;
      let mergedSkuCode = target.skuCode;
      let mergedPack = target.defaultPack;
      let mergedSellingPrice = target.sellingPrice;
      let mergedCostPrice = target.costPrice;
      let mergedNotes = target.notes;

      for (const src of sources) {
        const extraSup =
          normProdKeyDb(src.name) !== normProdKeyDb(target.name)
            ? [src.name, ...src.supplierAliases]
            : src.supplierAliases;
        mergedSupplierAliases = mergeAliasLists(mergedSupplierAliases, extraSup);
        mergedVendingAliases = mergeAliasLists(mergedVendingAliases, src.vendingAliases);
        if (!mergedBrand && src.brand) mergedBrand = src.brand;
        if (!mergedBarcode && src.barcode) mergedBarcode = src.barcode;
        if (!mergedSkuCode && src.skuCode) mergedSkuCode = src.skuCode;
        if (mergedPack == null && src.defaultPack != null) mergedPack = src.defaultPack;
        if (mergedSellingPrice == null && src.sellingPrice != null) mergedSellingPrice = src.sellingPrice;
        if (mergedCostPrice == null && src.costPrice != null) mergedCostPrice = src.costPrice;
        if (!mergedNotes && src.notes) mergedNotes = src.notes;
      }

      const [updatedTargetRow] = await tx
        .update(productCatalog)
        .set({
          skuCode: mergedSkuCode,
          brand: mergedBrand,
          barcode: mergedBarcode,
          defaultPack: mergedPack,
          sellingPrice: mergedSellingPrice,
          costPrice: mergedCostPrice,
          notes: mergedNotes,
          supplierAliases: mergedSupplierAliases as unknown as Record<string, unknown>,
          vendingAliases: mergedVendingAliases as unknown as Record<string, unknown>,
          updatedByUid: actorUid,
          updatedAt: new Date(),
        })
        .where(eq(productCatalog.id, targetId))
        .returning();

      // Re-link any receipt_records referencing removed sourceIds
      let updatedReceiptsCount = 0;
      const allRecs = await tx.select().from(receiptRecords);
      for (const rec of allRecs) {
        const items = Array.isArray(rec.items) ? (rec.items as ReceiptRecord['items']) : [];
        let touched = false;
        const nextItems = items.map((it) => {
          let nextIt = it;
          if (it.catalogProductId && removedIdSet.has(it.catalogProductId)) {
            nextIt = { ...nextIt, catalogProductId: targetId };
            touched = true;
          }
          if (Array.isArray(it.breakdown)) {
            let bdTouched = false;
            const nextBd = it.breakdown.map((b) => {
              if (b.catalogProductId && removedIdSet.has(b.catalogProductId)) {
                bdTouched = true;
                return { ...b, catalogProductId: targetId };
              }
              return b;
            });
            if (bdTouched) {
              nextIt = { ...nextIt, breakdown: nextBd };
              touched = true;
            }
          }
          return nextIt;
        });
        if (touched) {
          updatedReceiptsCount += 1;
          await tx
            .update(receiptRecords)
            .set({
              items: nextItems as unknown as Record<string, unknown>,
              updatedAt: new Date(),
            })
            .where(eq(receiptRecords.id, rec.id));
        }
      }

      // Re-link vending_workspaces mappings / stockEdits if needed
      const vwRows = await tx
        .select()
        .from(vendingWorkspaces)
        .where(eq(vendingWorkspaces.id, 'default'))
        .limit(1);
      if (vwRows.length) {
        const vw = vwRows[0];
        const mappings =
          vw.mappings && typeof vw.mappings === 'object' && !Array.isArray(vw.mappings)
            ? { ...(vw.mappings as Record<string, string>) }
            : {};
        let mapChanged = false;
        for (const [k, v] of Object.entries(mappings)) {
          for (const sid of removedIdSet) {
            if (v === `__cat__:${sid}`) {
              mappings[k] = `__cat__:${targetId}`;
              mapChanged = true;
            } else if (v === `cat:${sid}`) {
              mappings[k] = `cat:${targetId}`;
              mapChanged = true;
            }
          }
        }
        if (mapChanged) {
          await tx
            .update(vendingWorkspaces)
            .set({
              mappings: mappings as unknown as Record<string, unknown>,
              updatedByUid: actorUid,
              updatedAt: new Date(),
            })
            .where(eq(vendingWorkspaces.id, 'default'));
        }
      }

      await tx.delete(productCatalog).where(inArray(productCatalog.id, [...removedIdSet]));

      const allRows = await tx
        .select()
        .from(productCatalog)
        .orderBy(asc(productCatalog.name), asc(productCatalog.sizeLabel), asc(productCatalog.id));

      return {
        target: rowToCatalogProduct(updatedTargetRow),
        removedIds: [...removedIdSet],
        updatedReceiptsCount,
        products: allRows.map(rowToCatalogProduct),
      };
    });
  } catch (error) {
    console.error('Database query failed in mergeProductsInDb:', error);
    if (error instanceof Error && /not found|duplicate/i.test(error.message)) {
      throw error;
    }
    throw new Error('Unable to merge catalog products.', { cause: error });
  }
}
