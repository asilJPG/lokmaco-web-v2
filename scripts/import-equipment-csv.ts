/**
 * Замена описи ОС филиала строками из «Списка оборудования с планом»
 * или из «Списка по штукам» (формат узнаётся по шапке).
 *
 *   DATABASE_URL=… npx tsx scripts/import-equipment-csv.ts <файл.csv> [--filial 1] [--dry-run] [--backup-dir DIR]
 *
 * Что делает, одной транзакцией:
 *   1. сохраняет текущие карточки филиала и их наклейки в JSON (резервная копия);
 *   2. отвязывает наклейки от этих карточек (сами наклейки остаются, их можно клеить заново);
 *   3. удаляет карточки филиала;
 *   4. вставляет строки CSV как есть — без объединения и без досчёта цен;
 *   5. сверяет: число строк и общая сумма должны совпасть с файлом, иначе откат.
 *      «По штукам»: номера 001…N подряд без пропусков, сумма — со строкой «ИТОГО».
 *
 * ⚠️ Боевую базу (Supabase) скрипт трогает только с флагом --prod — это
 * делается после явного согласия владельца.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { UNIT_CSV_HEADER, parseCsv, parseEquipmentCsv, parseUnitCsv } from '../lib/equipment/csv';

/** Первый список (сводный, 173 строки) сверяется с известными цифрами. */
const SUMMARY_ROWS = 173;
const SUMMARY_SUM = 1_302_762_070;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const file = process.argv[2];
  if (!file || file.startsWith('--')) throw new Error('Укажите путь к CSV');
  const filialId = parseInt(arg('--filial') || '1', 10);
  const dry = process.argv.includes('--dry-run');
  const prod = process.argv.includes('--prod');
  const backupDir = arg('--backup-dir') || 'backups';

  const url = process.env.DATABASE_URL || '';
  const remote = /supabase\.com|pooler\./.test(url);
  if (!url) throw new Error('Нет DATABASE_URL');
  if (remote && !prod) throw new Error('Это боевая база. Запуск только с --prod и после согласия владельца.');

  const text = readFileSync(file, 'utf8');
  const units = parseCsv(text)[0]?.[0]?.trim() === UNIT_CSV_HEADER[0];
  let rows: (ReturnType<typeof parseEquipmentCsv>[number] & { number?: string })[];
  let expectRows: number, expectSum: number;
  if (units) {
    const u = parseUnitCsv(text);
    rows = u.rows;
    if (u.total === null) throw new Error('В файле нет строки «ИТОГО» — не с чем сверять');
    const gap = u.rows.findIndex((r, i) => Number(r.number) !== i + 1);
    if (gap >= 0) throw new Error(`Номера идут не подряд: строка ${u.rows[gap].line}, номер ${u.rows[gap].number}`);
    expectRows = u.rows.length;
    expectSum = u.total;
  } else {
    rows = parseEquipmentCsv(text);
    expectRows = SUMMARY_ROWS;
    expectSum = SUMMARY_SUM;
  }
  // Цены бывают с копейками (602 933,33) — сверка до сума, как в «ИТОГО».
  const fileSum = rows.reduce((s, r) => s + (r.total ?? 0), 0);
  console.log(`Файл (${units ? 'по штукам' : 'сводный'}): ${rows.length} строк, сумма ${Math.round(fileSum).toLocaleString('ru-RU')}`);
  if (rows.length !== expectRows || Math.round(fileSum) !== expectSum) {
    throw new Error(`Файл не сходится: ждали ${expectRows} строк и ${expectSum}`);
  }

  const pool = new Pool({ connectionString: url, ssl: remote ? { rejectUnauthorized: false } : undefined });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const fil = await c.query('SELECT id, name FROM filials WHERE id = $1', [filialId]);
    if (!fil.rowCount) throw new Error(`Филиала ${filialId} нет`);
    console.log(`Филиал: ${fil.rows[0].id} «${fil.rows[0].name}»`);

    const old = await c.query('SELECT * FROM assets WHERE filial_id = $1', [filialId]);
    const oldTags = await c.query(
      'SELECT * FROM asset_tags WHERE asset_id IN (SELECT id FROM assets WHERE filial_id = $1)', [filialId]);
    mkdirSync(backupDir, { recursive: true });
    const backup = join(backupDir, `assets-filial${filialId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(backup, JSON.stringify({ assets: old.rows, tags: oldTags.rows }, null, 1));
    console.log(`Резервная копия: ${backup} (карточек ${old.rowCount}, привязанных наклеек ${oldTags.rowCount})`);

    await c.query(
      `UPDATE asset_tags SET asset_id = NULL, bound_at = NULL, bound_by = NULL
        WHERE asset_id IN (SELECT id FROM assets WHERE filial_id = $1)`, [filialId]);
    const del = await c.query('DELETE FROM assets WHERE filial_id = $1', [filialId]);
    console.log(`Удалено старых карточек: ${del.rowCount}`);

    const width = String(rows.length).length < 3 ? 3 : String(rows.length).length;
    for (const [i, r] of rows.entries()) {
      await c.query(
        `INSERT INTO assets (filial_id, inv_number, name, category, location, responsible_person, quantity,
           initial_cost, unit_price, size, plan_numbers, notes, status, source, sort_order, commissioning_date)
         VALUES ($1,$2,$3,$4,$5,'',$6,$7,$8,$9,$10,$11,'in_use','plan',$12,NULL)`,
        [filialId, `OS-${r.number ?? String(i + 1).padStart(width, '0')}`, r.name, r.category, r.location, r.quantity,
          r.total === null ? null : String(r.total), r.unitPrice === null ? null : String(r.unitPrice),
          r.size, r.planNumbers, r.note, r.number ? Number(r.number) : i + 1],
      );
    }

    const check = await c.query(
      `SELECT count(*)::int AS n, coalesce(sum(initial_cost), 0)::numeric AS s,
              count(*) FILTER (WHERE initial_cost IS NULL)::int AS no_price
         FROM assets WHERE filial_id = $1`, [filialId]);
    const { n, s, no_price } = check.rows[0];
    console.log(`В базе после импорта: ${n} строк, сумма ${Math.round(Number(s)).toLocaleString('ru-RU')}, без цены ${no_price}`);
    if (n !== expectRows || Math.round(Number(s)) !== expectSum) throw new Error('Сверка не сошлась — откат');

    if (dry) { await c.query('ROLLBACK'); console.log('Пробный прогон: изменения откачены.'); }
    else { await c.query('COMMIT'); console.log('Готово: изменения сохранены.'); }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => { console.error('Ошибка:', (e as Error).message); process.exit(1); });
