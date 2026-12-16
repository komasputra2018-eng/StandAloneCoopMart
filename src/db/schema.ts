import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull().default('staff'),
  active: boolean('active').notNull().default(true),
  lastLogin: timestamp('last_login'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const workspaceSettings = pgTable('workspace_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid').references(() => users.uid, { onDelete: 'set null' }),
  userEmail: text('user_email').notNull(),
  role: text('role').notNull(),
  category: text('category').notNull(),
  action: text('action').notNull(),
  status: text('status').notNull(),
  detail: text('detail').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const receiptRecords = pgTable('receipt_records', {
  id: serial('id').primaryKey(),
  clientId: integer('client_id').notNull(),
  sig: text('sig').notNull(),
  name: text('name').notNull(),
  status: text('status').notNull(),
  error: text('error').notNull().default(''),
  header: jsonb('header').notNull(),
  items: jsonb('items').notNull(),
  thumb: text('thumb').notNull().default(''),
  createdByUid: text('created_by_uid').references(() => users.uid, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const bankStatements = pgTable('bank_statements', {
  id: serial('id').primaryKey(),
  sig: text('sig').notNull().unique(),
  bank: text('bank').notNull(),
  name: text('name').notNull(),
  createdIso: text('created_iso'),
  createdSource: text('created_source').notNull().default(''),
  meta: jsonb('meta').notNull(),
  txns: jsonb('txns').notNull(),
  validation: jsonb('validation').notNull(),
  carry: jsonb('carry'),
  createdByUid: text('created_by_uid').references(() => users.uid, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const vendingWorkspaces = pgTable('vending_workspaces', {
  id: text('id').primaryKey().default('default'),
  sales: jsonb('sales').notNull(),
  filePurchases: jsonb('file_purchases').notNull(),
  mappings: jsonb('mappings').notNull(),
  stockEdits: jsonb('stock_edits').notNull(),
  posImportBatches: jsonb('pos_import_batches').notNull().default([]),
  updatedByUid: text('updated_by_uid').references(() => users.uid, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const workspaceArchives = pgTable('workspace_archives', {
  id: serial('id').primaryKey(),
  label: text('label').notNull(),
  periodStart: text('period_start').notNull().default(''),
  periodEnd: text('period_end').notNull().default(''),
  receiptsCount: integer('receipts_count').notNull().default(0),
  statementsCount: integer('statements_count').notNull().default(0),
  salesCount: integer('sales_count').notNull().default(0),
  receipts: jsonb('receipts').notNull(),
  statements: jsonb('statements').notNull(),
  vending: jsonb('vending').notNull(),
  archivedByUid: text('archived_by_uid').references(() => users.uid, {
    onDelete: 'set null',
  }),
  archivedByEmail: text('archived_by_email').notNull().default(''),
  archivedAt: timestamp('archived_at').defaultNow().notNull(),
});

export const productCatalog = pgTable('product_catalog', {
  id: serial('id').primaryKey(),
  skuCode: text('sku_code').notNull().default(''),
  name: text('name').notNull(),
  sizeLabel: text('size_label').notNull().default('Standard'),
  brand: text('brand').notNull().default(''),
  categoryGroup: text('category_group').notNull().default('Other'),
  subCategory: text('sub_category').notNull().default('Uncategorized'),
  uom: text('uom').notNull().default('pcs'),
  defaultPack: integer('default_pack'),
  sellingPrice: doublePrecision('selling_price'),
  costPrice: doublePrecision('cost_price'),
  minStock: doublePrecision('min_stock').notNull().default(5),
  barcode: text('barcode').notNull().default(''),
  supplierAliases: jsonb('supplier_aliases').notNull().default([]),
  vendingAliases: jsonb('vending_aliases').notNull().default([]),
  active: boolean('active').notNull().default(true),
  notes: text('notes').notNull().default(''),
  updatedByUid: text('updated_by_uid').references(() => users.uid, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
