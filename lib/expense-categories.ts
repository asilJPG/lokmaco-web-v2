/**
 * Статьи расходов из сейфа и приведение свободных названий в порядок.
 *
 * Раньше расход вводили одной строкой как попало («ЗП 10,09-20,09»,
 * «роялти за август 5%»). Исходный текст в базе не трогаем — по нему
 * определяем статью и показываем аккуратно: «Зарплата · 10.09–20.09».
 * Новые расходы сохраняют статью явно (details.category).
 *
 * `iiko` — счета iiko, на которые такой расход заносится актом услуг: по ним
 * сверяем, внесён ли расход в iiko.
 */

export type ExpenseCategoryId =
  | 'salary' | 'rent' | 'royalty' | 'marketing' | 'repair' | 'products' | 'utilities' | 'other';

export const EXPENSE_CATEGORIES: { id: ExpenseCategoryId; title: string; hint: string; iiko: string[] }[] = [
  { id: 'salary', title: 'Зарплата', hint: 'период, например 01.12–10.12, или имя', iiko: ['Зарплата'] },
  { id: 'rent', title: 'Аренда помещения', hint: 'за какой месяц', iiko: ['Аренда помещение', 'Аренда квартира'] },
  { id: 'royalty', title: 'Роялти', hint: 'за какой месяц', iiko: ['Роялти'] },
  { id: 'marketing', title: 'Маркетинг', hint: 'блогер, съёмка, реклама…', iiko: ['Маркетинговые расходы', 'Полиграфические услуги'] },
  { id: 'repair', title: 'Ремонт и стройка', hint: 'что делали', iiko: ['Ремонт и благоустройство', 'Подвал Стройка', 'Прочие расходы'] },
  { id: 'products', title: 'Закуп продуктов', hint: 'у кого / что', iiko: [] },
  { id: 'utilities', title: 'Коммунальные услуги', hint: 'свет, газ, вода…', iiko: ['Коммунальные услуги'] },
  { id: 'other', title: 'Прочее', hint: 'за что', iiko: [] },
];

export const categoryById = (id: string | null | undefined) =>
  EXPENSE_CATEGORIES.find((c) => c.id === id) || EXPENSE_CATEGORIES[EXPENSE_CATEGORIES.length - 1];

const RULES: [ExpenseCategoryId, RegExp][] = [
  ['salary', /(^|[^а-я])з\.?\s?п([^а-я]|$)|зарплат|преми|оклад/i],
  ['rent', /аренд/i],
  ['royalty', /роялти/i],
  ['marketing', /блогер|видеограф|фотограф|мобилограф|маркетинг|реклам|smm|съ[её]мк/i],
  ['repair', /ремонт|кафель|подвал|строй|стройк/i],
  ['products', /закуп|продукт|бозорлик|мевалар|овощ|фрукт/i],
  ['utilities', /коммунал|свет|газ|электр/i],
];

export function classifyExpense(name: string): ExpenseCategoryId {
  for (const [id, re] of RULES) if (re.test(name)) return id;
  return 'other';
}

const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const MONTH_NUM: Record<string, string> = {
  январ: '01', феврал: '02', март: '03', апрел: '04', ма: '05', июн: '06', июл: '07', август: '08', сентябр: '09', октябр: '10', ноябр: '11', декабр: '12',
};
const pad = (d: string) => d.padStart(2, '0');

/** «10,09-20,09», «01-10.07», «21-31 май», «01.12 - 10.12» → «10.09–20.09». */
export function normalizePeriods(s: string): string {
  return s
    // 10,09-20,09 / 01.12 - 10.12
    .replace(/(\d{1,2})[.,](\d{1,2})\s*[-–—]\s*(\d{1,2})[.,](\d{1,2})/g, (_, a, b, c, d) => `${pad(a)}.${pad(b)}–${pad(c)}.${pad(d)}`)
    // 01-10.07
    .replace(/(^|[^\d.])(\d{1,2})\s*[-–—]\s*(\d{1,2})[.,](\d{1,2})/g, (_, p, a, b, m) => `${p}${pad(a)}.${pad(m)}–${pad(b)}.${pad(m)}`)
    // 21-31 май / 01-10 июнь
    .replace(/(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+([а-я]+)/gi, (all, a, b, w: string) => {
      const key = MONTHS.find((m) => w.toLowerCase().startsWith(m));
      return key ? `${pad(a)}.${MONTH_NUM[key]}–${pad(b)}.${MONTH_NUM[key]}` : all;
    });
}

/** Слова, которые уже сказаны статьёй, — из описания убираем. */
const CATEGORY_WORDS: Record<ExpenseCategoryId, RegExp> = {
  salary: /(^|\s)(зарплата|з\.?\s?п)(\s+сотрудник(ов|ам)?)?(\s|$)/gi,
  rent: /(^|\s)аренда(\s+помещени[еяй])?(\s|$)/gi,
  royalty: /(^|\s)роялти(\s|$)/gi,
  marketing: /(^|\s)маркетинг(\s|$)/gi,
  repair: /(^|\s)ремонт(\s|$)/gi,
  products: /(^|\s)закуп(\s|$)/gi,
  utilities: /(^|\s)коммунальн(ые|ых)\s+услуг[иа]?(\s|$)/gi,
  other: /$^/g,
};

/** Описание без названия статьи: «ЗП сотрудников 21.10 - 31.10» → «21.10–31.10». */
export function expenseDetail(name: string, category: ExpenseCategoryId): string {
  // Новые записи сохраняются как «Статья · описание» — статью отрезаем целиком.
  const title = categoryById(category).title;
  let s = name.trim();
  if (s.toLowerCase().startsWith(`${title.toLowerCase()} ·`)) s = s.slice(title.length + 2);
  s = ` ${s} `;
  s = s.replace(CATEGORY_WORDS[category], ' ');
  s = normalizePeriods(s)
    .replace(/(^|\s)за(\s|$)/gi, ' ')
    .replace(/\(нал\)/gi, '(наличными)')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^[·:,\-–—]\s*/, '');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/** Как показывать расход: статья + описание. */
export function describeExpense(name: string, category?: string | null): { category: ExpenseCategoryId; title: string; detail: string } {
  const id = (category && EXPENSE_CATEGORIES.some((c) => c.id === category) ? category : classifyExpense(name)) as ExpenseCategoryId;
  const detail = expenseDetail(name, id);
  return { category: id, title: categoryById(id).title, detail };
}
