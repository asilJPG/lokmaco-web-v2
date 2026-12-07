import { parseStringPromise } from 'xml2js';
import { withIikoSession, iikoGetText } from '@/lib/iiko';
import { resolveIikoCreds } from '@/lib/filial-iiko';
import { AUDIT_EVENT_TYPES, buildCashAudit, parseEvents, type CashAudit, type PayTypeInfo } from '@/lib/cash-audit';

const empCache = new Map<number, { data: Map<string, string>; at: number }>();
const EMP_TTL = 30 * 60_000;

async function loadEmployeeNames(filialId: number): Promise<Map<string, string>> {
  const hit = empCache.get(filialId);
  if (hit && Date.now() - hit.at < EMP_TTL) return hit.data;
  const { xml: creds } = await resolveIikoCreds(filialId);
  const xml = await withIikoSession((t) => iikoGetText('employees', t, creds), creds);
  const map = new Map<string, string>();
  if (xml) {
    const parsed = await parseStringPromise(xml);
    // Удалённых тоже берём: уволенный кассир в отчёте должен быть с именем.
    for (const e of parsed?.employees?.employee ?? []) {
      const id = e.id?.[0];
      const name = e.name?.[0];
      if (id && name) map.set(id, name);
    }
  }
  empCache.set(filialId, { data: map, at: Date.now() });
  return map;
}

function nextDay(d: string): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

/**
 * Журнал событий за [from 00:00, to+1 00:00) по местному времени сервера iiko.
 * ⚠️ Без фильтра по типам журнал весит ~4,5 МБ на день (каждое добавление
 * блюда, вход по PIN…), поэтому просим только нужные события — POST с
 * `eventsRequestData`; так это десятки КБ.
 */
async function loadEvents(filialId: number, from: string, to: string): Promise<string> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  if (!creds.server || !creds.login) throw new Error('iiko не настроен для филиала');
  const body = `<eventsRequestData><events>${AUDIT_EVENT_TYPES.map((t) => `<event>${t}</event>`).join('')}</events></eventsRequestData>`;
  return withIikoSession(async (token) => {
    const url = `${creds.server}/resto/api/events?key=${token}&from_time=${from}T00:00:00.000&to_time=${nextDay(to)}T00:00:00.000`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml' },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`iiko events: ${res.status}`);
    return res.text();
  }, creds);
}

/**
 * Справочник типов оплат: наличные ли и фискальные ли. В журнале событий
 * только названия («Наличные» и «Наличные-»), а разница между ними — есть ли
 * фискальный чек; берём это из OLAP, чтобы не гадать по названию.
 */
async function loadPayTypes(filialId: number, from: string, to: string): Promise<Map<string, PayTypeInfo>> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  const map = new Map<string, PayTypeInfo>();
  try {
    await withIikoSession(async (token) => {
      const res = await fetch(`${creds.server}/resto/api/v2/reports/olap`, {
        method: 'POST',
        headers: { Cookie: `key=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'SALES', buildSummary: 'false',
          groupByRowFields: ['PayTypes', 'PayTypes.IsPrintCheque', 'PayTypes.Group'], groupByColFields: [],
          aggregateFields: ['DishDiscountSumInt'],
          filters: { 'OpenDate.Typed': { filterType: 'DateRange', periodType: 'CUSTOM', from, to: nextDay(to), includeLow: 'true', includeHigh: 'false' } },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return;
      for (const r of ((await res.json())?.data ?? []) as Record<string, string>[]) {
        if (!r.PayTypes || !r['PayTypes.Group']) continue;
        map.set(r.PayTypes, { cash: r['PayTypes.Group'] === 'CASH', fiscal: r['PayTypes.IsPrintCheque'] === 'FISCAL' });
      }
    }, creds);
  } catch {
    // Без справочника отчёт всё равно соберётся — по названиям.
  }
  return map;
}

export async function getCashAudit(filialId: number, from: string, to: string): Promise<CashAudit> {
  const [xml, names, payTypes] = await Promise.all([
    loadEvents(filialId, from, to), loadEmployeeNames(filialId), loadPayTypes(filialId, from, to),
  ]);
  return buildCashAudit(parseEvents(xml), names, payTypes);
}
