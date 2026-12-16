import type {
  AppConfig,
  RaciCode,
  RaciMatrix,
  RaciModuleId,
  RbacMatrix,
  RoleId,
} from '../types/app.ts';

export const ROLE_LABELS: Record<RoleId, string> = {
  superadmin: 'Super Admin',
  admin: 'Admin',
  manager: 'Manager',
  staff: 'Staff',
  viewer: 'Auditor',
  guest: 'Guest (Pending)',
};

export const DEFAULT_RBAC: RbacMatrix = {
  superadmin: {
    'tab.pos': true,
    'tab.posSales': true,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': true,
    'tab.setup': true,
    'tab.admin': true,
    'act.edit': true,
    'act.manageProducts': true,
    'act.export': true,
    'act.delete': true,
    'act.manageUsers': true,
    'act.manageRbac': true,
    'act.viewAudit': true,
    'act.exportAudit': true,
    'act.clearAudit': true,
    'act.manageConfig': true,
    'act.resetWorkspace': true,
    'tab.kb': true,
  },
  admin: {
    'tab.pos': true,
    'tab.posSales': true,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': true,
    'tab.setup': false,
    'tab.admin': true,
    'act.edit': true,
    'act.manageProducts': true,
    'act.export': true,
    'act.delete': true,
    'act.manageUsers': true,
    'act.manageRbac': false,
    'act.viewAudit': true,
    'act.exportAudit': true,
    'act.clearAudit': false,
    'act.manageConfig': true,
    'act.resetWorkspace': false,
    'tab.kb': false,
  },
  manager: {
    'tab.pos': true,
    'tab.posSales': true,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': false,
    'tab.setup': false,
    'tab.admin': true,
    'act.edit': true,
    'act.manageProducts': true,
    'act.export': true,
    'act.delete': true,
    'act.manageUsers': false,
    'act.manageRbac': false,
    'act.viewAudit': true,
    'act.exportAudit': true,
    'act.clearAudit': false,
    'act.manageConfig': false,
    'act.resetWorkspace': false,
    'tab.kb': false,
  },
  staff: {
    'tab.pos': true,
    'tab.posSales': true,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': false,
    'tab.setup': false,
    'tab.admin': false,
    'act.edit': true,
    'act.manageProducts': false,
    'act.export': true,
    'act.delete': false,
    'act.manageUsers': false,
    'act.manageRbac': false,
    'act.viewAudit': false,
    'act.exportAudit': false,
    'act.clearAudit': false,
    'act.manageConfig': false,
    'act.resetWorkspace': false,
    'tab.kb': false,
  },
  viewer: {
    'tab.pos': true,
    'tab.posSales': true,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': false,
    'tab.setup': false,
    'tab.admin': true,
    'act.edit': false,
    'act.manageProducts': false,
    'act.export': false,
    'act.delete': false,
    'act.manageUsers': false,
    'act.manageRbac': false,
    'act.viewAudit': true,
    'act.exportAudit': true,
    'act.clearAudit': false,
    'act.manageConfig': false,
    'act.resetWorkspace': false,
    'tab.kb': false,
  },
  guest: {
    'tab.pos': false,
    'tab.posSales': false,
    'tab.receipts': true,
    'tab.products': true,
    'tab.statements': true,
    'tab.vending': true,
    'tab.stock': true,
    'tab.match': true,
    'tab.reports': true,
    'tab.backup': false,
    'tab.setup': false,
    'tab.admin': false,
    'act.edit': false,
    'act.manageProducts': false,
    'act.export': false,
    'act.delete': false,
    'act.manageUsers': false,
    'act.manageRbac': false,
    'act.viewAudit': false,
    'act.exportAudit': false,
    'act.clearAudit': false,
    'act.manageConfig': false,
    'act.resetWorkspace': false,
    'tab.kb': false,
  },
};

export interface RaciModuleDef {
  id: RaciModuleId;
  group: 'Operations' | 'Reconciliation' | 'Administration';
  label: string;
  desc: string;
}

export const RACI_MODULES: RaciModuleDef[] = [
  { id: 'mod.pos', group: 'Operations', label: 'POS Counter & Cash Register', desc: 'Scan barcodes/QR, ring up sales, open cash drawer & sync Z-Read' },
  { id: 'mod.posSales', group: 'Operations', label: 'POS Sales Ledger (CRUD & Exports)', desc: 'View, create, edit, filter, paginate & export Own/Imported POS sales with timestamps' },
  { id: 'mod.receipts', group: 'Operations', label: 'Supplier Receipts & Costing', desc: 'Upload, AI read, verify invoices & supplier credit notes' },
  { id: 'mod.products', group: 'Operations', label: 'Master Product Catalog', desc: 'Create, edit, bulk import & merge barcode-first SKUs' },
  { id: 'mod.statements', group: 'Operations', label: 'Bank Statements', desc: 'Parse bank PDFs, categorize & verify balances' },
  { id: 'mod.vending', group: 'Operations', label: 'POS Sales Import', desc: 'Import POS CSV/XLSX reports, column templates & SKU mapping' },
  { id: 'mod.stock', group: 'Operations', label: 'Retail Shelf Stock', desc: 'Opening stock, restock units, shrinkage adjustments & reorder alerts' },
  { id: 'mod.match', group: 'Reconciliation', label: 'Bank & Cash Reconciliation', desc: 'Match supplier invoices & daily POS Z-Read cash drawer' },
  { id: 'mod.reports', group: 'Reconciliation', label: 'Retail Reports & P&L', desc: 'Department margins, dead stock, inflation & PDF/Excel exports' },
  { id: 'mod.config', group: 'Administration', label: 'Store Name, Theme & Settings', desc: 'Store branding, currency, timeout & workspace config' },
  { id: 'mod.users', group: 'Administration', label: 'Team Users & Approvals', desc: 'Approve new sign-ins, assign roles & disable users' },
  { id: 'mod.rbac', group: 'Administration', label: 'Roles & RACI Matrix', desc: 'Define menu access & RACI responsibilities' },
  { id: 'mod.setup', group: 'Administration', label: 'AI Setup & Connections', desc: 'Gemini model checks & Cloud workspace configuration' },
  { id: 'mod.backup', group: 'Administration', label: 'Backup & Restore', desc: 'Export/restore local brand & category rules' },
  { id: 'mod.audit', group: 'Administration', label: 'Audit Trail', desc: 'Inspect, export & clear workspace audit logs' },
  { id: 'mod.reset', group: 'Administration', label: 'Clear Month / Reset Database', desc: 'Destructive monthly clear & full database reset' },
  { id: 'mod.kb', group: 'Administration', label: 'Knowledge Base (Super Admin)', desc: 'Dual-mode architecture, PC-to-PC transfer, Git sync & system playbook' },
];

export const DEFAULT_RACI: RaciMatrix = {
  'mod.pos': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: '-' },
  'mod.posSales': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: '-' },
  'mod.receipts': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: 'I' },
  'mod.products': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'I', viewer: 'I', guest: 'I' },
  'mod.statements': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: 'I' },
  'mod.vending': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: 'I' },
  'mod.stock': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'R', viewer: 'I', guest: 'I' },
  'mod.match': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'C', viewer: 'I', guest: 'I' },
  'mod.reports': { superadmin: 'A', admin: 'A', manager: 'R', staff: 'C', viewer: 'C', guest: 'I' },
  'mod.config': { superadmin: 'A', admin: 'R', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.users': { superadmin: 'A', admin: 'R', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.rbac': { superadmin: 'A', admin: 'C', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.setup': { superadmin: 'A', admin: '-', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.backup': { superadmin: 'A', admin: 'R', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.audit': { superadmin: 'A', admin: 'R', manager: 'C', staff: '-', viewer: 'R', guest: '-' },
  'mod.reset': { superadmin: 'A', admin: '-', manager: '-', staff: '-', viewer: '-', guest: '-' },
  'mod.kb': { superadmin: 'A', admin: '-', manager: '-', staff: '-', viewer: '-', guest: '-' },
};

const isVisible = (code: RaciCode | undefined): boolean => Boolean(code && code !== '-');
const isExec = (code: RaciCode | undefined): boolean => code === 'A' || code === 'R';
const isOwner = (code: RaciCode | undefined): boolean => code === 'A';

export function applyRaciToRbac(raci: RaciMatrix, base?: RbacMatrix): RbacMatrix {
  const next = structuredClone(base || DEFAULT_RBAC);
  (Object.keys(next) as RoleId[]).forEach((role) => {
    const g = (mod: RaciModuleId): RaciCode => raci[mod]?.[role] || '-';

    next[role]['tab.pos'] = isVisible(g('mod.pos'));
    next[role]['tab.posSales'] = isVisible(g('mod.posSales'));
    next[role]['tab.receipts'] = isVisible(g('mod.receipts'));
    next[role]['tab.products'] = isVisible(g('mod.products'));
    next[role]['tab.statements'] = isVisible(g('mod.statements'));
    next[role]['tab.vending'] = isVisible(g('mod.vending'));
    next[role]['tab.stock'] = isVisible(g('mod.stock'));
    next[role]['tab.match'] = isVisible(g('mod.match'));
    next[role]['tab.reports'] = isVisible(g('mod.reports'));

    next[role]['act.manageConfig'] = isExec(g('mod.config'));
    next[role]['act.manageUsers'] = isExec(g('mod.users'));
    next[role]['act.manageRbac'] = isOwner(g('mod.rbac'));
    next[role]['tab.setup'] = isExec(g('mod.setup'));
    next[role]['tab.backup'] = isExec(g('mod.backup'));
    next[role]['act.viewAudit'] = isVisible(g('mod.audit'));
    next[role]['act.exportAudit'] = g('mod.audit') === 'A' || g('mod.audit') === 'R' || g('mod.audit') === 'C';
    next[role]['act.clearAudit'] = isOwner(g('mod.audit'));
    next[role]['act.resetWorkspace'] = isOwner(g('mod.reset')) || isExec(g('mod.reset'));
    next[role]['tab.kb'] = role === 'superadmin' || isOwner(g('mod.kb'));

    next[role]['tab.admin'] =
      next[role]['act.manageConfig'] ||
      next[role]['act.manageUsers'] ||
      next[role]['act.manageRbac'] ||
      next[role]['tab.setup'] ||
      next[role]['tab.backup'] ||
      next[role]['act.viewAudit'] ||
      next[role]['tab.kb'];

    const opsMods: RaciModuleId[] = ['mod.pos', 'mod.posSales', 'mod.receipts', 'mod.statements', 'mod.vending', 'mod.stock', 'mod.match'];
    next[role]['act.edit'] = opsMods.some((m) => isExec(g(m)));
    next[role]['act.delete'] = opsMods.some((m) => isOwner(g(m))) || isOwner(g('mod.products')) || isExec(g('mod.reset'));
    next[role]['act.manageProducts'] = isExec(g('mod.products'));
    next[role]['act.export'] =
      isExec(g('mod.reports')) ||
      g('mod.reports') === 'C' ||
      opsMods.some((m) => isExec(g(m)));
  });

  // Safety lock: Super Admin retains all governance & core permissions
  (Object.keys(next.superadmin) as Array<keyof typeof next.superadmin>).forEach((perm) => {
    next.superadmin[perm] = true;
  });
  return next;
}

export const DEFAULT_CONFIG: AppConfig = {
  appName: 'Co-op Mart Back-Office',
  theme: 'system',
  themeEnabled: true,
  accentTheme: 'teal',
  defaultTab: 'receipts',
  envLabel: '',
  currency: 'RM',
  timeoutMins: 30,
  maxFail: 5,
  lockMins: 5,
  minPwLen: 6,
  auditCap: 1000,
  logExports: true,
  logDenied: true,
  posCounterName: 'Counter 1',
  posReceiptFooter: 'Thank you for shopping at Co-op Mart!',
  posDuitNowQr: '',
  posAutoKickDrawer: true,
  posBaudRate: 9600,
};
