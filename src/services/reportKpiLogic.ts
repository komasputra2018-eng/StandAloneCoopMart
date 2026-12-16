import type {
  CatalogProduct,
  ProductCategoryGroup,
  ProductSubCategory,
  PurchaseLine,
  ReceiptRecord,
  ReportCategorySelection,
  ReportMonthlyExpense,
  ReportVendingPrefs,
  VendingSaleRow,
  VendingStockEdit,
} from '../types/app';
import {
  ALL_SUBCATEGORIES_BY_GROUP,
  RETAIL_DEPARTMENTS,
  groupForSubCategory,
  normalizeCategorySelection,
} from './retailTaxonomy';
import {
  buildCatalogIndex,
  computeStockReconciliation,
  formatCatalogProductLabel,
  matchCatalogProductForVendingName,
  normCatalogText,
  type StockSkuRow,
} from './stockLogic';
import { round2 } from './storage';
import { isFailedSale, isReturnSale, normKey } from './vendingLogic';

export const REPORT_CATEGORY_GROUPS: ProductCategoryGroup[] = RETAIL_DEPARTMENTS;

export { ALL_SUBCATEGORIES_BY_GROUP, groupForSubCategory };

interface BuiltinCategoryRule {
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  keywords: string[];
}

const BUILTIN_CATEGORY_RULES: BuiltinCategoryRule[] = [
  {
    group: 'Beverages',
    subCategory: 'Isotonic & Energy',
    keywords: [
      '100PLUS', '100 PLUS', 'REVIVE', 'GATORADE', 'POCARI', 'ISOTONIC',
      'RED BULL', 'REDBULL', 'MONSTER ENERGY', 'EXTRA JOSS', 'LIVITA',
      'M150', 'M-150', 'STING', 'PRIME HYDRATION', 'ENERGY DRINK',
    ],
  },
  {
    group: 'Beverages',
    subCategory: 'Coffee & Tea',
    keywords: [
      'NESCAFE', 'WONDA', 'ALICAFE', 'ALI CAFE', 'OLDTOWN', 'OLD TOWN',
      'KOPI', 'COFFEE', 'ESPRESSO', 'LATTE', 'CAPPUCCINO', 'MOCHA',
      'AMERICANO', 'MACCHIATO', 'POKKA', 'HEAVEN AND EARTH', 'HEAVEN & EARTH',
      'FUZE TEA', 'ICE LEMON TEA', 'LEMON TEA', 'GREEN TEA', 'OOLONG',
      'OCHA', 'BOH', 'LIPTON', 'TEH TARIK', 'MILK TEA', 'TEH BUNGA',
      'BLACK TEA', 'PASSION TEA', 'PEACH TEA', 'MATCHA', 'CHAI', 'TEA',
    ],
  },
  {
    group: 'Beverages',
    subCategory: 'Dairy & Chocolate Milk',
    keywords: [
      'MILO', 'DUTCH LADY', 'FARMHOUSE', 'FARM FRESH', 'GOODDAY',
      'MARIGOLD', 'MAGNOLIA', 'VICO', 'OVALTINE', 'HORLICKS', 'YAKULT',
      'VITAGEN', 'CALPIS', 'NUTRIGEN', 'CHOCOLATE MILK', 'CHOC MILK',
      'STRAWBERRY MILK', 'BANANA MILK', 'KURMA MILK', 'FRESH MILK',
      'FULL CREAM', 'LOW FAT MILK', 'UHT MILK', 'SUSU', 'MILK', 'HL ',
    ],
  },
  {
    group: 'Beverages',
    subCategory: 'Asian / Herbal & Soy',
    keywords: [
      'YEOS', 'YEO S', "YEO'S", 'DRINHO', 'HOMESOY', 'VSOY', 'V-SOY',
      'SOYA', 'SOYBEAN', 'SOY MILK', 'SOY ', 'CHRYSANTHEMUM', 'WINTERMELON',
      'WINTER MELON', 'KUNDUR', 'SUGARCANE', 'SUGAR CANE', 'TEBU', 'CINCAU',
      'GRASS JELLY', 'LYCHEE', 'LAICI', 'LONGAN', 'BARLEY', 'LO HAN GUO',
      'HERBAL', 'BANDUNG', 'SIRAP', 'ASAM BOI', 'CALAMANSI', 'KASTURI',
      'BIRD NEST', 'BIRDS NEST', 'CHENG TNG',
    ],
  },
  {
    group: 'Beverages',
    subCategory: 'Carbonated Soft Drinks',
    keywords: [
      'COCA COLA', 'COCA-COLA', 'COKE', 'PEPSI', 'SPRITE', '7UP', '7 UP',
      'SEVEN UP', 'MIRINDA', 'FANTA', 'F&N', 'KICKAPOO', 'MOUNTAIN DEW',
      'MTN DEW', 'A&W', 'SARSI', 'ROOT BEER', 'CREAM SODA', 'ICE CREAM SODA',
      'SCHWEPPES', 'SHANDY', 'DR PEPPER', 'MUG', 'SODA', 'CARBONATED', 'COLA', 'ZAPPEL',
    ],
  },
  {
    group: 'Beverages',
    subCategory: 'Water & Juices',
    keywords: [
      'SPRITZER', 'DESA', 'CACTUS', 'BLEU', 'SEAMASTER', 'SEA MASTER',
      'EVIAN', 'MINERAL', 'DRINKING WATER', 'PURE WATER', 'AIR MINERAL',
      'WATER', 'MINUTE MAID', 'TROPICANA', 'TWISTER', 'RIBENA', 'SUNQUICK',
      'PEEL FRESH', 'JUICE', 'JUS', 'COCONUT', 'KELAPA', 'ALOE VERA',
      'VITAMIN WATER',
    ],
  },
  {
    group: 'Fresh & Frozen',
    subCategory: 'Fresh Produce & Eggs',
    keywords: [
      'TELUR', 'EGG', 'EGGS', 'OMEGA EGG', 'BANANA', 'PISANG', 'APPLE',
      'ORANGE', 'SAYUR', 'VEGETABLE', 'TOMATO', 'CHILLI', 'CILI', 'ONION',
      'BAWANG', 'GARLIC', 'POTATO', 'KENTANG', 'FRESH FRUIT', 'SALAD',
    ],
  },
  {
    group: 'Fresh & Frozen',
    subCategory: 'Chilled Dairy & Yogurt',
    keywords: [
      'YOGURT', 'YOGHURT', 'CHEESE', 'BUTTER', 'MENTEG', 'CREAM CHEESE',
      'CHILLED', 'MARGARINE', 'PLANTA', 'LACTEL', 'ANLENE',
    ],
  },
  {
    group: 'Fresh & Frozen',
    subCategory: 'Frozen Foods & Ice Cream',
    keywords: [
      'ICE CREAM', 'AISKRIM', 'WALLS', "WALL'S", 'NESTLE ICE', 'MAGNUM',
      'CORNETTO', 'FROZEN', 'NUGGET', 'SAUSAGE', 'FRANKFURTER', 'BURGER',
      'DIM SUM', 'PAU', 'KARIPAP', 'ROTI CANAI', 'PRATA', 'RAMLY', 'AYAMAS',
      'MEATBALL', 'FISHBALL', 'FISH CAKE',
    ],
  },
  {
    group: 'Fresh & Frozen',
    subCategory: 'Ready-to-Eat & Deli',
    keywords: [
      'ONIGIRI', 'BENTO', 'SANDWICH', 'NASI LEMAK', 'MEE GORENG PACK',
      'READY TO EAT', 'CHILLED MEAL', 'WRAP',
    ],
  },
  {
    group: 'Groceries',
    subCategory: 'Rice, Grains & Pasta',
    keywords: [
      'BERAS', 'RICE', 'JASMINE', 'BASMATHI', 'FAIZA', 'CAP RAMBUTAN',
      'SPAGHETTI', 'PASTA', 'MACARONI', 'PREGO', 'KIMBALL PASTA', 'BIHUN',
      'MEE HOON', 'VERMICELLI', 'KUAY TEOW', 'FLOUR', 'TEPUNG', 'OAT',
      'QUAKER', 'CEREAL', 'KOKO KRUNCH', 'CORNFLAKES', 'HONEY STARS',
    ],
  },
  {
    group: 'Groceries',
    subCategory: 'Cooking Oil & Condiments',
    keywords: [
      'MINYAK MASAK', 'COOKING OIL', 'SAJI', 'BURUH', 'ALIF', 'VESAWIT',
      'SERI MURNI', 'SOY SAUCE', 'KICAP', 'JALEN', 'KIPAS UDANG', 'OYSTER SAUCE',
      'SOS TIRAM', 'CHILLI SAUCE', 'SOS CILI', 'TOMATO SAUCE', 'LIFE ',
      'VINEGAR', 'GARAM', 'SALT', 'GULA', 'SUGAR', 'PEPPER', 'LADA',
      'CURRY POWDER', 'KARI', 'ADABI', 'BABAS', "BABA'S", 'MAYONNAISE', 'KEWPIE',
      'SANTAN', 'KARA', 'AYAM BRAND SARDINE',
    ],
  },
  {
    group: 'Groceries',
    subCategory: 'Canned & Jarred Goods',
    keywords: [
      'SARDINE', 'SARDIN', 'MACKEREL', 'TUNA', 'AYAM BRAND', 'MARINA',
      'BAKED BEANS', 'SWEET CORN', 'MUSHROOM', 'KAYA', 'PEANUT BUTTER',
      'JAM', 'NUTELLA', 'HONEY', 'MADU', 'CONDENSED MILK', 'SUSU PEKAT',
      'EVAPORATED MILK', 'SUSU CAIR', 'F&N TEAPOT', 'CARNATION',
    ],
  },
  {
    group: 'Groceries',
    subCategory: 'Dry Goods & Spreads',
    keywords: [
      'MILO TIN', 'MILO PACK', 'NESCAFE JAR', 'COFFEE POWDER', 'KOPI O',
      'TEA BAG', 'TEABAG', 'BOH PACK', 'CREAMER', 'COFFEEMATE', 'IKAN BILIS',
      'BELACAN', 'UDANG KERING',
    ],
  },
  {
    group: 'Snacks',
    subCategory: 'Bakery & Bread',
    keywords: [
      'GARDENIA', 'MASSIMO', 'MIGHTY WHITE', 'TWIGGIES', 'DELICIA',
      'SQUIGGLES', 'CROISSANT', 'KROISAN', 'ROTI', 'BUN', 'BREAD',
      'WAFFLE', 'MUFFIN', 'DONUT', 'DOUGHNUT', 'PASTRY', 'SWISS ROLL',
      'LONDON ROLL', 'LAYER CAKE', 'CAKE', 'KEK', 'TOAST', 'PUFF', 'PIE', 'BUTTERSCOTCH',
    ],
  },
  {
    group: 'Snacks',
    subCategory: 'Instant & Cup Meals',
    keywords: [
      'MAMEE CHEF', 'MAGGI', 'CUP NOODLE', 'CUP NOODLES', 'NISSIN',
      'SAMYANG', 'INDOMIE', 'CINTAN', 'MEE SEGERA', 'INSTANT NOODLE',
      'HOT CUP', 'NOODLE', 'RAMEN', 'MI GORENG', 'TOMYAM', 'LAKSA',
      'PORRIDGE', 'BUBUR', 'KNORR',
    ],
  },
  {
    group: 'Snacks',
    subCategory: 'Biscuits & Wafers',
    keywords: [
      'OREO', 'LEXUS', 'MUNCHY', 'HUP SENG', 'JACOB', 'JULIE',
      'CHIPS MORE', 'CHIPSMORE', 'OAT KRUNCH', 'TIGER BISCUIT', 'BISCUIT',
      'BISKUT', 'LOACKER', 'NABATI', 'RICHEESE', 'TANGO', 'APOLLO',
      'WAFER', 'CRACKER', 'CREAM CRACKER', 'POCKY', 'YAN YAN', 'PRETZ',
      'HELLO PANDA', 'KOALA', 'COOKIE', 'COOKIES', 'MARIE', 'TART',
    ],
  },
  {
    group: 'Snacks',
    subCategory: 'Chocolate & Candy Bars',
    keywords: [
      'KITKAT', 'KIT KAT', 'SNICKERS', 'CADBURY', 'DAIRY MILK', 'MARS',
      'TWIX', 'BOUNTY', 'MILKY WAY', 'TOBLERONE', 'FERRERO', 'ROCHER',
      'KINDER', 'BUENO', 'M&M', 'MNM', 'CLOUD 9', 'CLOUD9', 'CRISPY',
      'NIPS', 'VOCHELLE', 'BERYL', 'ZIP', 'MENTOS', 'SKITTLES', 'HARIBO',
      'SUGUS', 'CHUPA', 'HACKS', 'FISHERMAN', 'GUMMY', 'CANDY', 'MINT',
      'LOLLIPOP', 'CHOC BAR', 'CHOCOLATE', 'CHOC ',
    ],
  },
  {
    group: 'Snacks',
    subCategory: 'Snacks & Chips (Jajan)',
    keywords: [
      'MAMEE', 'MI-MI', 'MI MI', 'MIMI', 'TAM TAM', 'TAMTAM', 'TWISTIES',
      'SUPER RING', 'SUPERRING', 'CHEESE RING', 'DOUBLE DECKER',
      'ROLLER COASTER', 'ROTA', 'CHIPSTER', 'MISTER POTATO', 'MR POTATO',
      'PRINGLES', 'LAYS', "LAY'S", 'CALBEE', 'JACKER', 'DING DANG', 'TORA',
      'CHEEZELS', 'CHICKADEES', 'PIATOS', 'TAO KAE NOI', 'SEAWEED',
      'RUMPAI LAUT', 'KEROPOK', 'KEREPEK', 'POTATO', 'CHIPS', 'SNACK',
      'JAJAN', 'TONG GARDEN', 'PAGODA', 'PEANUT', 'CASHEW', 'ALMOND',
      'PISTACHIO', 'NUTS', 'POPCORN', 'MURUKU', 'KUACI', 'NACHOS', 'DORITOS', 'KACANG',
    ],
  },
  {
    group: 'Household',
    subCategory: 'Cleaning & Laundry',
    keywords: [
      'DYNAMO', 'BREEZE', 'TOP ', 'DAIA', 'FAB ', 'DOWNY', 'SOFTLAN',
      'DETERGENT', 'SABUN BASUH', 'BLEACH', 'CLOROX', 'DETTOL LIQUID',
      'GLO', 'SUNLIGHT', 'AXION', 'DISHWASH', 'PENCUCI PINGGAN',
      'AJAX', 'MR MUSCLE', 'HARPIC', 'FEBREEZE', 'AMBI PUR', 'RIDSECT',
      'SHIELDTOX', 'SPONGE', 'MOP', 'BROOM',
    ],
  },
  {
    group: 'Household',
    subCategory: 'Paper & Disposables',
    keywords: [
      'TISSUE', 'TISU', 'KLEENEX', 'PREMIER', 'SCOTT', 'CUTIE COMPACT',
      'TOILET ROLL', 'KITCHEN TOWEL', 'GARBAGE BAG', 'PLASTIC BAG',
      'PLASTIK SAMPAH', 'ALUMINIUM FOIL', 'CLING WRAP', 'PAPER CUP',
      'PAPER PLATE', 'STRAW',
    ],
  },
  {
    group: 'Household',
    subCategory: 'Home & Kitchen Supplies',
    keywords: [
      'BATTERY', 'BATERI', 'ENERGIZER', 'DURACELL', 'PANASONIC BATTERY',
      'LIGHTER', 'MANCIS', 'CANDLE', 'LILIN', 'TUPPERWARE', 'CONTAINER',
      'PADLOCK', 'CABLE', 'CHARGER', 'BULB',
    ],
  },
  {
    group: 'Personal Care',
    subCategory: 'Oral & Bath Care',
    keywords: [
      'COLGATE', 'DARLIE', 'SENSODYNE', 'ORAL-B', 'TOOTHPASTE', 'UBAT GIGI',
      'TOOTHBRUSH', 'BERUS GIGI', 'LISTERINE', 'LIFEBUOY', 'LUX',
      'SHOKUBUTSU', 'DETTOL SOAP', 'DOVE', 'JOHNSON', 'BODY WASH', 'SABUN MANDI',
      'HAND WASH', 'SANITIZER',
    ],
  },
  {
    group: 'Personal Care',
    subCategory: 'Skin, Hair & Hygiene',
    keywords: [
      'HEAD & SHOULDERS', 'SUNSILK', 'PANTENE', 'CLEAR', 'SAFI',
      'SHAMPOO', 'SYAMPU', 'CONDITIONER', 'DEODORANT', 'REXONA', 'NIVEA',
      'GARNIER', 'VASELINE', 'LOTION', 'BEDAK', 'POWDER', 'KOTEX',
      'LAURIER', 'WHISPER', 'SANITARY PAD', 'DIAPER', 'PAMPERS', 'DRYPERS',
      'HUGGIES', 'WET WIPES', 'SHAVER', 'GILLETTE', 'COTTON', 'PANADOL', 'PLASTER',
    ],
  },
  {
    group: 'Stationery',
    subCategory: 'Writing & School Supplies',
    keywords: [
      'FABER CASTELL', 'FABER-CASTELL', 'PILOT', 'STABILO', 'PENTEL',
      'BUNCHO', 'BALLPEN', 'BALL PEN', 'GEL PEN', 'PEN ', 'PENCIL',
      'PENSEL', 'ERASER', 'PEMADAM', 'SHARPENER', 'RULER', 'PEMBARIS',
      'MARKER', 'HIGHLIGHTER', 'CRAYON', 'CORRECTION TAPE', 'LIQUID PAPER',
      'SCISSORS', 'GLUE', 'GAM', 'UHU',
    ],
  },
  {
    group: 'Stationery',
    subCategory: 'Office & Paper Goods',
    keywords: [
      'A4 PAPER', 'NOTEBOOK', 'BUKU NOTA', 'EXERCISE BOOK', 'BUKU LATIHAN',
      'FOOLSCAP', 'FOLDER', 'FILE', 'BINDER', 'ENVELOPE', 'SAMPUL',
      'STICKY NOTE', 'POST-IT', 'STAPLER', 'STAPLES', 'CELLOPHANE TAPE',
      'MASKING TAPE', 'CALCULATOR', 'STAMP',
    ],
  },
];

export type ClassificationSource = 'override' | 'custom_rule' | 'auto' | 'uncategorized';

export interface ClassifiedProduct {
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  source: ClassificationSource;
}

export function classifyReportProduct(
  productName: string,
  prefs: ReportVendingPrefs,
): ClassifiedProduct {
  const cleanName = String(productName || '').trim();
  const key = normKey(cleanName);

  const override: ReportCategorySelection | undefined =
    prefs.productOverrides[key] || prefs.productOverrides[cleanName];
  if (override) {
    return normalizeCategorySelection(override.group, override.subCategory) as ClassifiedProduct & {
      source: ClassificationSource;
    } extends never
      ? never
      : { group: ProductCategoryGroup; subCategory: ProductSubCategory; source: 'override' };
  }

  const hay = ` ${cleanName.toUpperCase()} ${key} `;

  for (const rule of prefs.keywordRules || []) {
    const kw = String(rule.keyword || '').trim().toUpperCase();
    if (!kw) continue;
    const kwNorm = normKey(kw);
    if (hay.includes(kw) || (kwNorm && hay.includes(kwNorm))) {
      const normalized = normalizeCategorySelection(rule.group, rule.subCategory);
      return {
        group: normalized.group,
        subCategory: normalized.subCategory,
        source: 'custom_rule',
      };
    }
  }

  for (const rule of BUILTIN_CATEGORY_RULES) {
    for (const kw of rule.keywords) {
      if (hay.includes(kw)) {
        return {
          group: rule.group,
          subCategory: rule.subCategory,
          source: 'auto',
        };
      }
    }
  }

  return {
    group: 'Other',
    subCategory: 'Uncategorized',
    source: 'uncategorized',
  };
}

export function classifyReportProductWithCatalog(
  productName: string,
  catalogProduct: CatalogProduct | null | undefined,
  prefs: ReportVendingPrefs,
): ClassifiedProduct {
  const cleanName = String(productName || '').trim();
  const key = normKey(cleanName);

  const override: ReportCategorySelection | undefined =
    prefs.productOverrides[key] || prefs.productOverrides[cleanName];
  if (override) {
    const normalized = normalizeCategorySelection(override.group, override.subCategory);
    return {
      group: normalized.group,
      subCategory: normalized.subCategory,
      source: 'override',
    };
  }

  if (
    catalogProduct &&
    catalogProduct.subCategory &&
    catalogProduct.subCategory !== 'Uncategorized'
  ) {
    const normalized = normalizeCategorySelection(
      catalogProduct.categoryGroup,
      catalogProduct.subCategory,
    );
    return {
      group: normalized.group,
      subCategory: normalized.subCategory,
      source: 'override',
    };
  }

  if (catalogProduct && catalogProduct.categoryGroup && catalogProduct.categoryGroup !== 'Other') {
    const normalized = normalizeCategorySelection(
      catalogProduct.categoryGroup,
      'Uncategorized',
    );
    return {
      group: normalized.group,
      subCategory: 'Uncategorized',
      source: 'override',
    };
  }

  return classifyReportProduct(productName, prefs);
}

export interface ReportSaleInput {
  batch: string;
  dateIso: string;
  hour: number;
  dow: number;
  machine: string; // Counter / Outlet
  product: string;
  barcode?: string;
  skuCode?: string;
  posCategory?: string;
  qty: number;
  grossAmount?: number;
  discount?: number;
  sales: number;
  machineCost: number;
  payment: string;
  status: string;
  refunded: boolean;
  isVoid?: boolean;
  isReturn?: boolean;
}

export interface ReportBankInput {
  dateIso: string;
  description: string;
  category: string;
  isQR?: boolean;
  credit: number;
  debit: number;
}

export interface ReportCategoryGroupRow {
  group: ProductCategoryGroup;
  skuCount: number;
  unitsSold: number;
  revenue: number;
  revenueSharePct: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
}

export interface ReportSubCategoryRow {
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  skuCount: number;
  unitsSold: number;
  revenue: number;
  revenueSharePct: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  avgPrice: number;
}

export type StockRiskLevel = 'out' | 'critical' | 'low' | 'healthy' | 'untracked';

export interface ReportProductKpiRow {
  product: string;
  normProductKey: string;
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  categorySource: ClassificationSource;
  unitsSold: number;
  orderCount: number;
  avgPrice: number;
  revenue: number;
  unitCost: number | null;
  costSource: 'receipt' | 'machine' | 'missing';
  cogs: number;
  grossProfit: number;
  grossMarginPct: number | null;
  inStock: number | null;
  daysRemaining: number | null;
  stockRisk: StockRiskLevel;
  lastSaleDate: string;
  machines: string[];
}

export interface ReportMachineKpiRow {
  machine: string;
  validOrders: number;
  failedOrders: number;
  successRatePct: number;
  unitsSold: number;
  revenue: number;
  revenueSharePct: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  cashlessRevenue: number;
  cashlessPct: number;
  avgTicket: number;
  activeDays: number;
  dailyAvgRevenue: number;
}

export interface ReportTimeBucket {
  key: number;
  label: string;
  orders: number;
  units: number;
  revenue: number;
}

export interface ReportStockAlertRow {
  skuKey: string;
  productName: string;
  sizeLabel: string;
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  bought: number;
  sold: number;
  inStock: number;
  minStock: number;
  suggestedReorderQty: number;
  counted: number | '';
  diff: number | '';
  avgUnitCost: number | null;
  stockValue: number | null;
  dailyVelocity: number;
  daysRemaining: number | null;
  daysSinceLastSale: number | null;
  lastSaleDate: string;
  risk: StockRiskLevel;
}

export interface ReportPaymentBreakdownRow {
  bucket: 'Cash' | 'QR / E-Wallet' | 'Card' | 'Other';
  orders: number;
  revenue: number;
  sharePct: number;
}

export interface ReportSupplierInflationRow {
  productName: string;
  sizeLabel: string;
  supplier: string;
  prevCost: number;
  latestCost: number;
  changePct: number;
  sellingPrice: number | null;
  lastPurchaseDate: string;
}

export interface ReportVendingAnalytics {
  kpis: {
    hasSales: boolean;
    grossSalesRevenue: number;
    discountsTotal: number;
    returnsCount: number;
    returnsAmount: number;
    totalSalesRevenue: number;
    totalUnitsSold: number;
    validOrderCount: number;
    totalAttemptedOrders: number;
    activeDays: number;
    dailyAvgRevenue: number;
    dailyAvgUnits: number;
    avgTransactionValue: number;
    failedOrderCount: number;
    failedAmount: number;
    unrefundedCount: number;
    unrefundedAmount: number;
    refundedCount: number;
    refundedAmount: number;
    vendSuccessRatePct: number;
    cashlessRevenue: number;
    cashlessOrders: number;
    qrRevenue: number;
    cardRevenue: number;
    cashRevenue: number;
    cashOrders: number;
    otherPayRevenue: number;
    otherPayOrders: number;
    cashlessMixPct: number;
    reconciledCogs: number;
    cogsReceiptMatchedPct: number;
    cogsMachineFallbackPct: number;
    grossProfit: number;
    grossMarginPct: number;
    bankCashlessCredits: number;
    cashlessBankVariance: number;
    wastageShrinkageUnits: number;
    wastageShrinkageCost: number;
    netInventoryValue: number;
    reorderAlertCount: number;
    priceInflationCount: number;
    operatingExpensesTotal: number;
    operatingExpensesBreakdown: ReportMonthlyExpense;
    capexTotal: number;
    scopedMonthKeys: string[];
    monthsWithExpensesCount: number;
    monthsWithCapexCount: number;
    netProfit: number;
    netMarginPct: number;
    netCashAfterCapex: number;
    peakHour: ReportTimeBucket | null;
    bestDow: ReportTimeBucket | null;
    totalTrackedSkus: number;
    outOfStockCount: number;
    criticalStockCount: number;
    lowStockCount: number;
    totalInStockUnits: number;
    totalStockValue: number;
    countedSkusCount: number;
    totalVarianceUnits: number;
    totalVarianceValue: number;
    uncategorizedProductCount: number;
  };
  categoryGroups: ReportCategoryGroupRow[];
  subCategories: ReportSubCategoryRow[];
  products: ReportProductKpiRow[];
  topBestSellers: ReportProductKpiRow[];
  highestMarginSkus: ReportProductKpiRow[];
  slowMovers: ReportStockAlertRow[];
  deadStockSkus: ReportStockAlertRow[];
  stockAlerts: ReportStockAlertRow[];
  machines: ReportMachineKpiRow[];
  paymentBreakdown: ReportPaymentBreakdownRow[];
  supplierInflation: ReportSupplierInflationRow[];
  hourly: ReportTimeBucket[];
  weekday: ReportTimeBucket[];
  allKnownProducts: string[];
}

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isCashPayment(payment: string): boolean {
  return /\b(?:cash|coin|coins|note|notes|bill|tunai|wang)\b/i.test(payment || '');
}

function isQrOrWalletPayment(payment: string): boolean {
  const p = String(payment || '');
  if (!p || isCashPayment(p)) return false;
  return /qr|duitnow|tng|touch|boost|grab|shopee|wallet|alipay|wechat|online|fpx|ewallet/i.test(p);
}

function isCardPayment(payment: string): boolean {
  const p = String(payment || '');
  if (!p || isCashPayment(p) || isQrOrWalletPayment(p)) return false;
  return /card|visa|master|debit|credit|paywave|mydebit|terminal|cashless/i.test(p);
}

function isCashlessPayment(payment: string): boolean {
  return isQrOrWalletPayment(payment) || isCardPayment(payment);
}

function isCashlessBankCredit(b: ReportBankInput): boolean {
  if (!(b.credit > 0)) return false;
  if (b.isQR) return true;
  const hay = `${b.category || ''} ${b.description || ''}`;
  return /qr|duitnow|tng|touch|boost|grab|shopee|merchant|e-?wallet|fpx|settlement|pos\s*credit|ipay|card|visa|master/i.test(
    hay,
  );
}

function isRowVoided(s: ReportSaleInput): boolean {
  return isFailedSale(s as unknown as VendingSaleRow);
}

export function sumMonthlyExpense(e?: ReportMonthlyExpense | null): number {
  if (!e) return 0;
  return round2(
    (e.rent || 0) +
      (e.electricity || 0) +
      (e.telemetry || 0) +
      (e.restockTransport || 0) +
      (e.staffCost || 0) +
      (e.marketingCost || 0) +
      (e.other || 0),
  );
}

export function sumMonthlyCapex(e?: ReportMonthlyExpense | null): number {
  if (!e) return 0;
  return round2(e.capex || 0);
}

function diffDaysIso(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    return null;
  }
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / 86400000));
}

export function computeReportVendingAnalytics(params: {
  filteredSales: ReportSaleInput[];
  filteredBank: ReportBankInput[];
  scopedReceipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  scopedFilePurchases: PurchaseLine[];
  scopedAllSales: VendingSaleRow[];
  scopedMappings: Record<string, string>;
  scopedStockEdits: Record<string, VendingStockEdit>;
  reportPrefs: ReportVendingPrefs;
  catalogProducts?: CatalogProduct[];
  explicitMonthKeys?: string[];
  deadStockDays?: number;
}): ReportVendingAnalytics {
  const {
    filteredSales,
    filteredBank,
    scopedReceipts,
    scopedFilePurchases,
    scopedAllSales,
    scopedMappings,
    scopedStockEdits,
    reportPrefs,
    catalogProducts = [],
    explicitMonthKeys,
    deadStockDays = 30,
  } = params;

  const catalogIndex = catalogProducts.length ? buildCatalogIndex(catalogProducts) : null;

  const stockRecon = computeStockReconciliation({
    receipts: scopedReceipts,
    filePurchases: scopedFilePurchases,
    sales: scopedAllSales,
    mappings: scopedMappings,
    stockEdits: scopedStockEdits,
    products: catalogProducts,
  });

  const skuByKey = new Map<string, StockSkuRow>();
  stockRecon.skus.forEach((sku) => {
    skuByKey.set(sku.skuKey, sku);
  });

  const saleMatchByNormProd = new Map<string, StockSkuRow>();
  stockRecon.saleMatches.forEach((m) => {
    if (m.matchedSkuKey && m.matchedSkuKey !== '__IGNORE__') {
      const sku = skuByKey.get(m.matchedSkuKey);
      if (sku) {
        saleMatchByNormProd.set(normKey(m.productClean), sku);
      }
    }
  });

  const validSales: ReportSaleInput[] = [];
  let failedOrderCount = 0;
  let failedAmount = 0;
  let refundedCount = 0;
  let refundedAmount = 0;
  let unrefundedCount = 0;
  let unrefundedAmount = 0;
  let returnsCount = 0;
  let returnsAmount = 0;
  let discountsTotal = 0;
  let grossSalesRevenue = 0;

  for (const s of filteredSales) {
    if (isRowVoided(s)) {
      failedOrderCount += 1;
      failedAmount = round2(failedAmount + (s.sales || 0));
      unrefundedCount += 1;
      unrefundedAmount = round2(unrefundedAmount + (s.sales || 0));
      continue;
    }
    if (isReturnSale(s as unknown as VendingSaleRow)) {
      returnsCount += 1;
      returnsAmount = round2(returnsAmount + Math.abs(s.sales || 0));
      refundedCount += 1;
      refundedAmount = round2(refundedAmount + Math.abs(s.sales || 0));
    }
    const disc = Math.abs(s.discount || 0);
    discountsTotal = round2(discountsTotal + disc);
    const g = s.grossAmount != null ? s.grossAmount : round2((s.sales || 0) + (s.qty < 0 ? -disc : disc));
    grossSalesRevenue = round2(grossSalesRevenue + g);
    validSales.push(s);
  }

  const activeDaySet = new Set<string>();
  const monthSet = new Set<string>();
  let latestReferenceDate = '';
  validSales.forEach((s) => {
    if (s.dateIso) {
      activeDaySet.add(s.dateIso);
      if (s.dateIso > latestReferenceDate) latestReferenceDate = s.dateIso;
      if (/^\d{4}-\d{2}/.test(s.dateIso)) monthSet.add(s.dateIso.slice(0, 7));
    }
  });
  if (!latestReferenceDate) {
    latestReferenceDate = new Date().toISOString().slice(0, 10);
  }
  if (explicitMonthKeys && explicitMonthKeys.length > 0) {
    explicitMonthKeys.forEach((m) => {
      if (/^\d{4}-\d{2}$/.test(m)) monthSet.add(m);
    });
  }
  const scopedMonthKeys = [...monthSet].sort();

  const activeDays = activeDaySet.size;
  const totalSalesRevenue = round2(validSales.reduce((a, s) => a + (s.sales || 0), 0));
  const totalUnitsSold = round2(validSales.reduce((a, s) => a + (s.qty || 0), 0));
  const validOrderCount = validSales.length;
  const totalAttemptedOrders = filteredSales.length;
  const vendSuccessRatePct =
    totalAttemptedOrders > 0 ? round2((validOrderCount / totalAttemptedOrders) * 100) : 100;
  const dailyAvgRevenue = activeDays > 0 ? round2(totalSalesRevenue / activeDays) : 0;
  const dailyAvgUnits = activeDays > 0 ? round2(totalUnitsSold / activeDays) : 0;
  const avgTransactionValue = validOrderCount > 0 ? round2(totalSalesRevenue / validOrderCount) : 0;

  let qrRevenue = 0;
  let qrOrders = 0;
  let cardRevenue = 0;
  let cardOrders = 0;
  let cashRevenue = 0;
  let cashOrders = 0;
  let otherPayRevenue = 0;
  let otherPayOrders = 0;

  let reconciledCogs = 0;
  let revenueWithReceiptCost = 0;
  let revenueWithMachineCost = 0;

  const prodAccMap = new Map<
    string,
    {
      product: string;
      normProductKey: string;
      catalogProduct: CatalogProduct | null;
      unitsSold: number;
      orderCount: number;
      revenue: number;
      cogs: number;
      receiptUnitSum: number;
      receiptUnits: number;
      machineCostSum: number;
      machineUnits: number;
      lastSaleDate: string;
      machines: Set<string>;
      sku: StockSkuRow | null;
    }
  >();

  const machineAccMap = new Map<
    string,
    {
      machine: string;
      validOrders: number;
      failedOrders: number;
      unitsSold: number;
      revenue: number;
      cogs: number;
      cashlessRevenue: number;
      days: Set<string>;
    }
  >();

  const ensureMachine = (name: string) => {
    const key = (name || 'Counter 1').trim() || 'Counter 1';
    let m = machineAccMap.get(key);
    if (!m) {
      m = {
        machine: key,
        validOrders: 0,
        failedOrders: 0,
        unitsSold: 0,
        revenue: 0,
        cogs: 0,
        cashlessRevenue: 0,
        days: new Set(),
      };
      machineAccMap.set(key, m);
    }
    return m;
  };

  for (const s of filteredSales) {
    if (isRowVoided(s)) {
      ensureMachine(s.machine).failedOrders += 1;
    }
  }

  const hourly: ReportTimeBucket[] = Array.from({ length: 24 }, (_, hr) => ({
    key: hr,
    label: `${String(hr).padStart(2, '0')}:00`,
    orders: 0,
    units: 0,
    revenue: 0,
  }));

  const weekday: ReportTimeBucket[] = DOW_LABELS.map((lbl, dow) => ({
    key: dow,
    label: lbl,
    orders: 0,
    units: 0,
    revenue: 0,
  }));

  for (const s of validSales) {
    const qty = s.qty ?? 1;
    const rev = s.sales || 0;
    const payCash = isCashPayment(s.payment);
    const payQr = isQrOrWalletPayment(s.payment);
    const payCard = isCardPayment(s.payment);
    const payCashless = payQr || payCard;

    if (payQr) {
      qrRevenue = round2(qrRevenue + rev);
      qrOrders += 1;
    } else if (payCard) {
      cardRevenue = round2(cardRevenue + rev);
      cardOrders += 1;
    } else if (payCash) {
      cashRevenue = round2(cashRevenue + rev);
      cashOrders += 1;
    } else {
      otherPayRevenue = round2(otherPayRevenue + rev);
      otherPayOrders += 1;
    }

    const rawProdName = s.product || 'Unknown Product';
    const normRawProd = normKey(rawProdName);
    const matchedSku = saleMatchByNormProd.get(normRawProd) || null;
    const matchedCatalog =
      (matchedSku?.catalogProductId && catalogIndex?.byId.get(matchedSku.catalogProductId)) ||
      (catalogIndex
        ? matchCatalogProductForVendingName(
            rawProdName,
            scopedMappings,
            catalogProducts,
            catalogIndex,
            { barcode: s.barcode, skuCode: s.skuCode },
          )?.product ?? null
        : null);
    const canonicalProductName = matchedCatalog
      ? formatCatalogProductLabel(matchedCatalog)
      : rawProdName;
    const prodGroupKey = matchedCatalog ? `cat:${matchedCatalog.id}` : normRawProd;

    const receiptUnitCost = matchedSku?.avgUnitCost ?? matchedCatalog?.costPrice ?? null;
    const unitPrice = qty !== 0 ? Math.abs(rev / qty) : 0;
    const machineUnitCost =
      s.machineCost > 0
        ? unitPrice > 0 && s.machineCost > unitPrice * 1.4 && Math.abs(qty) > 1
          ? round2(s.machineCost / Math.abs(qty))
          : s.machineCost
        : 0;

    let lineCost = 0;
    if (receiptUnitCost != null && receiptUnitCost >= 0) {
      lineCost = round2(receiptUnitCost * qty);
      revenueWithReceiptCost = round2(revenueWithReceiptCost + rev);
    } else if (machineUnitCost > 0) {
      lineCost = round2(machineUnitCost * qty);
      revenueWithMachineCost = round2(revenueWithMachineCost + rev);
    }
    reconciledCogs = round2(reconciledCogs + lineCost);

    let pa = prodAccMap.get(prodGroupKey);
    if (!pa) {
      pa = {
        product: canonicalProductName,
        normProductKey: prodGroupKey,
        catalogProduct: matchedCatalog,
        unitsSold: 0,
        orderCount: 0,
        revenue: 0,
        cogs: 0,
        receiptUnitSum: 0,
        receiptUnits: 0,
        machineCostSum: 0,
        machineUnits: 0,
        lastSaleDate: s.dateIso || '',
        machines: new Set(),
        sku: matchedSku,
      };
      prodAccMap.set(prodGroupKey, pa);
    }
    pa.unitsSold = round2(pa.unitsSold + qty);
    pa.orderCount += 1;
    pa.revenue = round2(pa.revenue + rev);
    pa.cogs = round2(pa.cogs + lineCost);
    if (receiptUnitCost != null) {
      pa.receiptUnitSum += receiptUnitCost * Math.abs(qty);
      pa.receiptUnits += Math.abs(qty);
    } else if (machineUnitCost > 0) {
      pa.machineCostSum += machineUnitCost * Math.abs(qty);
      pa.machineUnits += Math.abs(qty);
    }
    if (s.dateIso && s.dateIso > pa.lastSaleDate) pa.lastSaleDate = s.dateIso;
    if (s.machine) pa.machines.add(s.machine);
    if (!pa.sku && matchedSku) pa.sku = matchedSku;
    if (!pa.catalogProduct && matchedCatalog) pa.catalogProduct = matchedCatalog;

    const ma = ensureMachine(s.machine);
    ma.validOrders += 1;
    ma.unitsSold = round2(ma.unitsSold + qty);
    ma.revenue = round2(ma.revenue + rev);
    ma.cogs = round2(ma.cogs + lineCost);
    if (payCashless) ma.cashlessRevenue = round2(ma.cashlessRevenue + rev);
    if (s.dateIso) ma.days.add(s.dateIso);

    const hr = Number.isInteger(s.hour) && s.hour >= 0 && s.hour <= 23 ? s.hour : 12;
    hourly[hr].orders += 1;
    hourly[hr].units = round2(hourly[hr].units + qty);
    hourly[hr].revenue = round2(hourly[hr].revenue + rev);

    const dw = Number.isInteger(s.dow) && s.dow >= 0 && s.dow <= 6 ? s.dow : 0;
    weekday[dw].orders += 1;
    weekday[dw].units = round2(weekday[dw].units + qty);
    weekday[dw].revenue = round2(weekday[dw].revenue + rev);
  }

  const cashlessRevenue = round2(qrRevenue + cardRevenue);
  const cashlessOrders = qrOrders + cardOrders;
  const cashlessMixPct =
    totalSalesRevenue > 0 ? round2((cashlessRevenue / totalSalesRevenue) * 100) : 0;
  const cogsReceiptMatchedPct =
    totalSalesRevenue > 0 ? round2((revenueWithReceiptCost / totalSalesRevenue) * 100) : 0;
  const cogsMachineFallbackPct =
    totalSalesRevenue > 0 ? round2((revenueWithMachineCost / totalSalesRevenue) * 100) : 0;
  const grossProfit = round2(totalSalesRevenue - reconciledCogs);
  const grossMarginPct =
    totalSalesRevenue > 0 ? round2((grossProfit / totalSalesRevenue) * 100) : 0;

  const bankCashlessCredits = round2(
    filteredBank
      .filter(isCashlessBankCredit)
      .reduce((a, b) => a + (b.credit || 0), 0),
  );
  const cashlessBankVariance = round2(bankCashlessCredits - cashlessRevenue);

  const operatingExpensesBreakdown: ReportMonthlyExpense = {
    rent: 0,
    electricity: 0,
    telemetry: 0,
    restockTransport: 0,
    staffCost: 0,
    marketingCost: 0,
    other: 0,
    capex: 0,
  };
  let monthsWithExpensesCount = 0;
  let monthsWithCapexCount = 0;
  scopedMonthKeys.forEach((mk) => {
    const e = reportPrefs.monthlyExpenses[mk];
    if (!e) return;
    const t = sumMonthlyExpense(e);
    if (t > 0) monthsWithExpensesCount += 1;
    const cx = sumMonthlyCapex(e);
    if (cx > 0) monthsWithCapexCount += 1;
    operatingExpensesBreakdown.rent = round2(operatingExpensesBreakdown.rent + (e.rent || 0));
    operatingExpensesBreakdown.electricity = round2(
      operatingExpensesBreakdown.electricity + (e.electricity || 0),
    );
    operatingExpensesBreakdown.telemetry = round2(
      operatingExpensesBreakdown.telemetry + (e.telemetry || 0),
    );
    operatingExpensesBreakdown.restockTransport = round2(
      operatingExpensesBreakdown.restockTransport + (e.restockTransport || 0),
    );
    operatingExpensesBreakdown.staffCost = round2(
      (operatingExpensesBreakdown.staffCost || 0) + (e.staffCost || 0),
    );
    operatingExpensesBreakdown.marketingCost = round2(
      (operatingExpensesBreakdown.marketingCost || 0) + (e.marketingCost || 0),
    );
    operatingExpensesBreakdown.other = round2(operatingExpensesBreakdown.other + (e.other || 0));
    operatingExpensesBreakdown.capex = round2(
      (operatingExpensesBreakdown.capex || 0) + cx,
    );
  });
  const operatingExpensesTotal = sumMonthlyExpense(operatingExpensesBreakdown);
  const capexTotal = round2(operatingExpensesBreakdown.capex || 0);
  const wastageShrinkageUnits = stockRecon.totals.totalWastageUnits;
  const wastageShrinkageCost = stockRecon.totals.totalWastageCost;
  const netProfit = round2(grossProfit - operatingExpensesTotal - wastageShrinkageCost);
  const netMarginPct = totalSalesRevenue > 0 ? round2((netProfit / totalSalesRevenue) * 100) : 0;
  const netCashAfterCapex = round2(netProfit - capexTotal);

  const products: ReportProductKpiRow[] = [];
  const allKnownProductMap = new Map<string, string>();
  const skuDailyVelocityMap = new Map<string, number>();
  const skuLastSaleDateMap = new Map<string, string>();

  for (const pa of prodAccMap.values()) {
    allKnownProductMap.set(pa.normProductKey, pa.product);
    const matchedCatalog =
      pa.catalogProduct ||
      (pa.sku?.catalogProductId && catalogIndex?.byId.get(pa.sku.catalogProductId)) ||
      (catalogIndex
        ? matchCatalogProductForVendingName(
            pa.product,
            scopedMappings,
            catalogProducts,
            catalogIndex,
          )?.product ?? null
        : null);
    const cat = classifyReportProductWithCatalog(pa.product, matchedCatalog, reportPrefs);
    const avgPrice = pa.unitsSold !== 0 ? round2(pa.revenue / pa.unitsSold) : 0;
    const costSource: 'receipt' | 'machine' | 'missing' =
      pa.receiptUnits > 0 ? 'receipt' : pa.machineUnits > 0 ? 'machine' : 'missing';
    const unitCost =
      pa.receiptUnits > 0
        ? round2(pa.receiptUnitSum / pa.receiptUnits)
        : pa.machineUnits > 0
          ? round2(pa.machineCostSum / pa.machineUnits)
          : null;
    const gp = round2(pa.revenue - pa.cogs);
    const gmPct = pa.revenue > 0 ? round2((gp / pa.revenue) * 100) : null;

    const dailyVel = activeDays > 0 ? pa.unitsSold / activeDays : 0;
    if (pa.sku) {
      skuDailyVelocityMap.set(
        pa.sku.skuKey,
        (skuDailyVelocityMap.get(pa.sku.skuKey) || 0) + dailyVel,
      );
      const prevDt = skuLastSaleDateMap.get(pa.sku.skuKey) || '';
      if (pa.lastSaleDate > prevDt) skuLastSaleDateMap.set(pa.sku.skuKey, pa.lastSaleDate);
    }

    const inStock = pa.sku ? pa.sku.inStock : null;
    const minLevel = pa.sku ? pa.sku.minStock : matchedCatalog?.minStock ?? 5;
    let daysRemaining: number | null = null;
    let stockRisk: StockRiskLevel = 'untracked';
    if (inStock != null) {
      if (inStock <= 0) {
        stockRisk = 'out';
        daysRemaining = 0;
      } else if (dailyVel > 0) {
        daysRemaining = round2(inStock / dailyVel);
        stockRisk =
          inStock <= minLevel || daysRemaining < 7
            ? daysRemaining < 3
              ? 'critical'
              : 'low'
            : 'healthy';
      } else {
        stockRisk = inStock <= minLevel ? 'low' : 'healthy';
      }
    }

    products.push({
      product: pa.product,
      normProductKey: pa.normProductKey,
      group: cat.group,
      subCategory: cat.subCategory,
      categorySource: cat.source,
      unitsSold: pa.unitsSold,
      orderCount: pa.orderCount,
      avgPrice,
      revenue: pa.revenue,
      unitCost,
      costSource,
      cogs: pa.cogs,
      grossProfit: gp,
      grossMarginPct: gmPct,
      inStock,
      daysRemaining,
      stockRisk,
      lastSaleDate: pa.lastSaleDate,
      machines: [...pa.machines].sort(),
    });
  }
  products.sort((a, b) => b.revenue - a.revenue);

  const topBestSellers = products
    .slice()
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue)
    .slice(0, 20);

  const highestMarginSkus = products
    .filter((p) => p.revenue > 0 && p.grossMarginPct != null)
    .slice()
    .sort((a, b) => (b.grossMarginPct || 0) - (a.grossMarginPct || 0) || b.grossProfit - a.grossProfit)
    .slice(0, 20);

  stockRecon.skus.forEach((sku) => {
    const cat =
      sku.catalogProductId && catalogIndex
        ? catalogIndex.byId.get(sku.catalogProductId) || null
        : null;
    const k = cat ? `cat:${cat.id}` : normKey(sku.productName);
    const label = cat ? formatCatalogProductLabel(cat) : sku.productName;
    if (k && !allKnownProductMap.has(k)) allKnownProductMap.set(k, label);
  });
  scopedAllSales.forEach((s) => {
    const n = s.productClean || s.productRaw || '';
    const cat =
      n && catalogIndex
        ? matchCatalogProductForVendingName(
            n,
            scopedMappings,
            catalogProducts,
            catalogIndex,
          )?.product || null
        : null;
    const k = cat ? `cat:${cat.id}` : normKey(n);
    const label = cat ? formatCatalogProductLabel(cat) : n;
    if (k && !allKnownProductMap.has(k)) allKnownProductMap.set(k, label);
  });

  const groupAcc = new Map<
    ProductCategoryGroup,
    { skuSet: Set<string>; unitsSold: number; revenue: number; cogs: number }
  >();
  REPORT_CATEGORY_GROUPS.forEach((g) => {
    groupAcc.set(g, { skuSet: new Set(), unitsSold: 0, revenue: 0, cogs: 0 });
  });

  const subAcc = new Map<
    ProductSubCategory,
    {
      group: ProductCategoryGroup;
      skuSet: Set<string>;
      unitsSold: number;
      revenue: number;
      cogs: number;
    }
  >();

  for (const p of products) {
    const ga = groupAcc.get(p.group) || groupAcc.get('Other')!;
    ga.skuSet.add(p.normProductKey);
    ga.unitsSold = round2(ga.unitsSold + p.unitsSold);
    ga.revenue = round2(ga.revenue + p.revenue);
    ga.cogs = round2(ga.cogs + p.cogs);

    let sa = subAcc.get(p.subCategory);
    if (!sa) {
      sa = {
        group: p.group,
        skuSet: new Set(),
        unitsSold: 0,
        revenue: 0,
        cogs: 0,
      };
      subAcc.set(p.subCategory, sa);
    }
    sa.skuSet.add(p.normProductKey);
    sa.unitsSold = round2(sa.unitsSold + p.unitsSold);
    sa.revenue = round2(sa.revenue + p.revenue);
    sa.cogs = round2(sa.cogs + p.cogs);
  }

  const categoryGroups: ReportCategoryGroupRow[] = REPORT_CATEGORY_GROUPS.map((g) => {
    const a = groupAcc.get(g)!;
    const gp = round2(a.revenue - a.cogs);
    return {
      group: g,
      skuCount: a.skuSet.size,
      unitsSold: a.unitsSold,
      revenue: a.revenue,
      revenueSharePct: totalSalesRevenue > 0 ? round2((a.revenue / totalSalesRevenue) * 100) : 0,
      cogs: a.cogs,
      grossProfit: gp,
      grossMarginPct: a.revenue > 0 ? round2((gp / a.revenue) * 100) : 0,
    };
  });

  const subCategories: ReportSubCategoryRow[] = [...subAcc.entries()]
    .map(([subCategory, a]) => {
      const gp = round2(a.revenue - a.cogs);
      return {
        group: a.group,
        subCategory,
        skuCount: a.skuSet.size,
        unitsSold: a.unitsSold,
        revenue: a.revenue,
        revenueSharePct: totalSalesRevenue > 0 ? round2((a.revenue / totalSalesRevenue) * 100) : 0,
        cogs: a.cogs,
        grossProfit: gp,
        grossMarginPct: a.revenue > 0 ? round2((gp / a.revenue) * 100) : 0,
        avgPrice: a.unitsSold !== 0 ? round2(a.revenue / a.unitsSold) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  const machines: ReportMachineKpiRow[] = [...machineAccMap.values()]
    .map((m) => {
      const attempts = m.validOrders + m.failedOrders;
      const gp = round2(m.revenue - m.cogs);
      const daysCount = m.days.size;
      return {
        machine: m.machine,
        validOrders: m.validOrders,
        failedOrders: m.failedOrders,
        successRatePct: attempts > 0 ? round2((m.validOrders / attempts) * 100) : 100,
        unitsSold: m.unitsSold,
        revenue: m.revenue,
        revenueSharePct: totalSalesRevenue > 0 ? round2((m.revenue / totalSalesRevenue) * 100) : 0,
        cogs: m.cogs,
        grossProfit: gp,
        grossMarginPct: m.revenue > 0 ? round2((gp / m.revenue) * 100) : 0,
        cashlessRevenue: m.cashlessRevenue,
        cashlessPct: m.revenue > 0 ? round2((m.cashlessRevenue / m.revenue) * 100) : 0,
        avgTicket: m.validOrders > 0 ? round2(m.revenue / m.validOrders) : 0,
        activeDays: daysCount,
        dailyAvgRevenue: daysCount > 0 ? round2(m.revenue / daysCount) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  const paymentBreakdown: ReportPaymentBreakdownRow[] = (
    [
      { bucket: 'Cash' as const, orders: cashOrders, revenue: cashRevenue },
      { bucket: 'QR / E-Wallet' as const, orders: qrOrders, revenue: qrRevenue },
      { bucket: 'Card' as const, orders: cardOrders, revenue: cardRevenue },
      { bucket: 'Other' as const, orders: otherPayOrders, revenue: otherPayRevenue },
    ] as const
  )
    .filter((p) => p.orders > 0 || p.revenue !== 0)
    .map((p) => ({
      ...p,
      sharePct: totalSalesRevenue > 0 ? round2((p.revenue / totalSalesRevenue) * 100) : 0,
    }));

  const supplierInflation: ReportSupplierInflationRow[] = stockRecon.skus
    .filter(
      (s) =>
        s.latestUnitCost != null &&
        s.prevUnitCost != null &&
        s.costChangePct != null &&
        Math.abs(s.costChangePct) >= 1,
    )
    .map((s) => ({
      productName: s.productName,
      sizeLabel: s.sizeLabel,
      supplier: s.lastSupplier || s.suppliers[0] || '',
      prevCost: s.prevUnitCost!,
      latestCost: s.latestUnitCost!,
      changePct: s.costChangePct!,
      sellingPrice: s.sellingPrice,
      lastPurchaseDate: s.lastPurchaseDate,
    }))
    .sort((a, b) => b.changePct - a.changePct);

  let outOfStockCount = 0;
  let criticalStockCount = 0;
  let lowStockCount = 0;
  let countedSkusCount = 0;
  let totalVarianceUnits = 0;
  let totalVarianceValue = 0;

  const stockAlertsAll: ReportStockAlertRow[] = stockRecon.skus.map((sku) => {
    const matchedCatalog =
      sku.catalogProductId && catalogIndex ? catalogIndex.byId.get(sku.catalogProductId) || null : null;
    const cat = classifyReportProductWithCatalog(sku.productName, matchedCatalog, reportPrefs);
    const vel = round2(skuDailyVelocityMap.get(sku.skuKey) || 0);
    const lastSaleDate =
      skuLastSaleDateMap.get(sku.skuKey) ||
      sku.salesLinks.reduce((mx, sl) => {
        const sm = stockRecon.saleMatches.find((m) => m.productClean === sl.productClean);
        return sm && sm.lastSaleDate > mx ? sm.lastSaleDate : mx;
      }, '');
    const daysSinceLastSale = lastSaleDate ? diffDaysIso(lastSaleDate, latestReferenceDate) : null;

    let daysRemaining: number | null = null;
    let risk: StockRiskLevel = 'healthy';
    if (sku.inStock <= 0) {
      risk = 'out';
      daysRemaining = 0;
      outOfStockCount += 1;
    } else if (vel > 0) {
      daysRemaining = round2(sku.inStock / vel);
      if (daysRemaining < 3) {
        risk = 'critical';
        criticalStockCount += 1;
      } else if (daysRemaining < 7 || sku.inStock <= sku.minStock) {
        risk = 'low';
        lowStockCount += 1;
      }
    } else if (sku.inStock <= sku.minStock) {
      risk = 'low';
      lowStockCount += 1;
    }

    if (typeof sku.counted === 'number' && typeof sku.diff === 'number') {
      countedSkusCount += 1;
      totalVarianceUnits = round2(totalVarianceUnits + sku.diff);
      if (sku.avgUnitCost != null) {
        totalVarianceValue = round2(totalVarianceValue + sku.diff * sku.avgUnitCost);
      }
    }

    return {
      skuKey: sku.skuKey,
      productName: sku.productName,
      sizeLabel: sku.sizeLabel,
      group: cat.group,
      subCategory: cat.subCategory,
      bought: sku.bought,
      sold: sku.sold,
      inStock: sku.inStock,
      minStock: sku.minStock,
      suggestedReorderQty: sku.suggestedReorderQty,
      counted: sku.counted,
      diff: sku.diff,
      avgUnitCost: sku.avgUnitCost,
      stockValue: sku.stockValue,
      dailyVelocity: vel,
      daysRemaining,
      daysSinceLastSale,
      lastSaleDate,
      risk,
    };
  });

  const riskOrder: Record<StockRiskLevel, number> = {
    out: 0,
    critical: 1,
    low: 2,
    healthy: 3,
    untracked: 4,
  };

  const stockAlerts = stockAlertsAll
    .filter((r) => r.risk === 'out' || r.risk === 'critical' || r.risk === 'low')
    .sort(
      (a, b) =>
        riskOrder[a.risk] - riskOrder[b.risk] ||
        (a.daysRemaining ?? 999) - (b.daysRemaining ?? 999),
    );

  const slowMovers = stockAlertsAll
    .filter((r) => r.inStock > 0 && r.dailyVelocity <= 0.15)
    .sort((a, b) => (b.stockValue ?? b.inStock) - (a.stockValue ?? a.inStock));

  const deadStockSkus = stockAlertsAll
    .filter(
      (r) =>
        r.inStock > 0 &&
        (r.sold === 0 || (r.daysSinceLastSale != null && r.daysSinceLastSale >= deadStockDays)),
    )
    .sort((a, b) => (b.stockValue ?? b.inStock) - (a.stockValue ?? a.inStock));

  const peakHour =
    validOrderCount > 0
      ? hourly.slice().sort((a, b) => b.revenue - a.revenue || b.orders - a.orders)[0]
      : null;
  const bestDow =
    validOrderCount > 0
      ? weekday.slice().sort((a, b) => b.revenue - a.revenue || b.orders - a.orders)[0]
      : null;

  const allKnownProducts = [...allKnownProductMap.values()].sort((a, b) => a.localeCompare(b));
  const uncategorizedProductCount = allKnownProducts.filter((name) => {
    const matchedCat = catalogIndex
      ? catalogIndex.byNameOnly.get(normCatalogText(name))?.[0] ||
        matchCatalogProductForVendingName(name, scopedMappings, catalogProducts, catalogIndex)?.product ||
        null
      : null;
    return classifyReportProductWithCatalog(name, matchedCat, reportPrefs).group === 'Other';
  }).length;

  return {
    kpis: {
      hasSales: filteredSales.length > 0,
      grossSalesRevenue,
      discountsTotal,
      returnsCount,
      returnsAmount,
      totalSalesRevenue,
      totalUnitsSold,
      validOrderCount,
      totalAttemptedOrders,
      activeDays,
      dailyAvgRevenue,
      dailyAvgUnits,
      avgTransactionValue,
      failedOrderCount,
      failedAmount,
      unrefundedCount,
      unrefundedAmount,
      refundedCount,
      refundedAmount,
      vendSuccessRatePct,
      cashlessRevenue,
      cashlessOrders,
      qrRevenue,
      cardRevenue,
      cashRevenue,
      cashOrders,
      otherPayRevenue,
      otherPayOrders,
      cashlessMixPct,
      reconciledCogs,
      cogsReceiptMatchedPct,
      cogsMachineFallbackPct,
      grossProfit,
      grossMarginPct,
      bankCashlessCredits,
      cashlessBankVariance,
      wastageShrinkageUnits,
      wastageShrinkageCost,
      netInventoryValue: stockRecon.totals.totalStockValue,
      reorderAlertCount: stockRecon.totals.reorderAlertCount,
      priceInflationCount: stockRecon.totals.priceIncreaseCount,
      operatingExpensesTotal,
      operatingExpensesBreakdown,
      capexTotal,
      scopedMonthKeys,
      monthsWithExpensesCount,
      monthsWithCapexCount,
      netProfit,
      netMarginPct,
      netCashAfterCapex,
      peakHour,
      bestDow,
      totalTrackedSkus: stockRecon.skus.length,
      outOfStockCount,
      criticalStockCount,
      lowStockCount,
      totalInStockUnits: stockRecon.totals.totalInStockUnits,
      totalStockValue: stockRecon.totals.totalStockValue,
      countedSkusCount,
      totalVarianceUnits,
      totalVarianceValue,
      uncategorizedProductCount,
    },
    categoryGroups,
    subCategories,
    products,
    topBestSellers,
    highestMarginSkus,
    slowMovers,
    deadStockSkus,
    stockAlerts,
    machines,
    paymentBreakdown,
    supplierInflation,
    hourly,
    weekday,
    allKnownProducts,
  };
}

