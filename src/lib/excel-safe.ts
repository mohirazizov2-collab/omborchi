/**
 * Excel/CSV formula injection himoyasi.
 * "=", "+", "-", "@", TAB yoki CR bilan boshlanadigan matnlar Excel'da formula
 * sifatida bajarilishi mumkin (masalan, mahsulot nomi =HYPERLINK(...)).
 * Bunday qiymatlar oldiga apostrof qo'yiladi — Excel ularni oddiy matn deb ko'rsatadi.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function safeCell(value: unknown): unknown {
  if (typeof value === "string" && FORMULA_PREFIX.test(value)) return `'${value}`;
  return value;
}

export function excelSafe<T>(data: T): T {
  if (Array.isArray(data)) return data.map((item) => excelSafe(item)) as T;
  if (data && typeof data === "object" && !(data instanceof Date)) {
    return Object.fromEntries(
      Object.entries(data as Record<string, unknown>).map(([key, value]) => [key, excelSafe(value)])
    ) as T;
  }
  return safeCell(data) as T;
}
