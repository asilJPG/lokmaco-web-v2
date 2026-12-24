-- Опись ОС: поля из «Списка оборудования с планом» (24.12.2026).
-- Только добавление колонок со значениями по умолчанию: легаси, который
-- инсертит без них, продолжает работать.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS size TEXT NOT NULL DEFAULT '';
ALTER TABLE assets ADD COLUMN IF NOT EXISTS unit_price NUMERIC;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS plan_numbers TEXT NOT NULL DEFAULT '';
ALTER TABLE assets ADD COLUMN IF NOT EXISTS sort_order INTEGER;
