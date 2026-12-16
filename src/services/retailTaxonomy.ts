import type {
  ProductCategoryGroup,
  ProductSubCategory,
  ReportCategorySelection,
  StockAdjustmentReason,
  UomUnit,
} from '../types/app.ts';

export const UOM_OPTIONS: UomUnit[] = ['pcs', 'pack', 'box', 'kg', 'g', 'L'];

export const STOCK_ADJUSTMENT_REASONS: StockAdjustmentReason[] = [
  'Stock Take Variance',
  'Damaged',
  'Expired',
  'Wastage/Spoilage',
  'Internal Co-op Use',
  'Shrinkage/Loss',
];

export const WASTAGE_SHRINKAGE_REASONS = new Set<StockAdjustmentReason>([
  'Damaged',
  'Expired',
  'Wastage/Spoilage',
  'Internal Co-op Use',
  'Shrinkage/Loss',
]);

export const RETAIL_DEPARTMENTS: ProductCategoryGroup[] = [
  'Beverages',
  'Snacks',
  'Groceries',
  'Fresh & Frozen',
  'Household',
  'Personal Care',
  'Stationery',
  'Other',
];

export const ALL_SUBCATEGORIES_BY_GROUP: Record<ProductCategoryGroup, ProductSubCategory[]> = {
  Beverages: [
    'Carbonated Soft Drinks',
    'Isotonic & Energy',
    'Dairy & Chocolate Milk',
    'Coffee & Tea',
    'Asian / Herbal & Soy',
    'Water & Juices',
  ],
  Snacks: [
    'Snacks & Chips (Jajan)',
    'Chocolate & Candy Bars',
    'Biscuits & Wafers',
    'Bakery & Bread',
    'Instant & Cup Meals',
  ],
  Groceries: [
    'Rice, Grains & Pasta',
    'Cooking Oil & Condiments',
    'Canned & Jarred Goods',
    'Dry Goods & Spreads',
  ],
  'Fresh & Frozen': [
    'Fresh Produce & Eggs',
    'Chilled Dairy & Yogurt',
    'Frozen Foods & Ice Cream',
    'Ready-to-Eat & Deli',
  ],
  Household: [
    'Cleaning & Laundry',
    'Paper & Disposables',
    'Home & Kitchen Supplies',
  ],
  'Personal Care': [
    'Oral & Bath Care',
    'Skin, Hair & Hygiene',
  ],
  Stationery: [
    'Writing & School Supplies',
    'Office & Paper Goods',
  ],
  Other: ['Uncategorized'],
};

const VALID_DEPARTMENT_SET = new Set<ProductCategoryGroup>(RETAIL_DEPARTMENTS);
const SUBCATEGORY_TO_GROUP = new Map<ProductSubCategory, ProductCategoryGroup>();
const VALID_SUBCATEGORY_SET = new Set<ProductSubCategory>();

for (const dept of RETAIL_DEPARTMENTS) {
  for (const sc of ALL_SUBCATEGORIES_BY_GROUP[dept]) {
    SUBCATEGORY_TO_GROUP.set(sc, dept);
    VALID_SUBCATEGORY_SET.add(sc);
  }
}

export function normalizeDepartment(raw: unknown): ProductCategoryGroup {
  const s = String(raw || '').trim();
  if (s === 'Drink' || s === 'Drinks' || s === 'Beverage' || s === 'Beverages') {
    return 'Beverages';
  }
  if (
    s === 'Food & Snacks' ||
    s === 'Food & Snack' ||
    s === 'Snacks' ||
    s === 'Snack'
  ) {
    return 'Snacks';
  }
  if (s === 'Grocery' || s === 'Groceries') return 'Groceries';
  if (s === 'Fresh' || s === 'Frozen' || s === 'Fresh & Frozen' || s === 'Chilled') {
    return 'Fresh & Frozen';
  }
  if (s === 'Household' || s === 'Home Care') return 'Household';
  if (s === 'Personal Care' || s === 'Toiletries' || s === 'Hygiene') {
    return 'Personal Care';
  }
  if (s === 'Stationery' || s === 'Office' || s === 'School Supplies') {
    return 'Stationery';
  }
  if (VALID_DEPARTMENT_SET.has(s as ProductCategoryGroup)) {
    return s as ProductCategoryGroup;
  }
  return 'Other';
}

export function normalizeSubCategory(raw: unknown): ProductSubCategory {
  const s = String(raw || '').trim() as ProductSubCategory;
  if (VALID_SUBCATEGORY_SET.has(s)) return s;
  return 'Uncategorized';
}

export function groupForSubCategory(subCategory: ProductSubCategory): ProductCategoryGroup {
  return SUBCATEGORY_TO_GROUP.get(subCategory) || 'Other';
}

export function normalizeCategorySelection(
  rawGroup: unknown,
  rawSubCategory: unknown,
): ReportCategorySelection {
  const subCategory = normalizeSubCategory(rawSubCategory);
  if (subCategory !== 'Uncategorized') {
    return {
      group: groupForSubCategory(subCategory),
      subCategory,
    };
  }
  return {
    group: normalizeDepartment(rawGroup),
    subCategory: 'Uncategorized',
  };
}

export function normalizeUom(raw: unknown): UomUnit {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pack' || s === 'pkt' || s === 'pck') return 'pack';
  if (s === 'box' || s === 'ctn' || s === 'carton' || s === 'case') return 'box';
  if (s === 'kg' || s === 'kilo' || s === 'kilogram') return 'kg';
  if (s === 'g' || s === 'gm' || s === 'gram' || s === 'grams') return 'g';
  if (s === 'l' || s === 'ltr' || s === 'liter' || s === 'litre') return 'L';
  return 'pcs';
}
