-- Overtime hours and explicit attendance on daily records.
-- Run once in the Supabase SQL editor before deploying the overtime / holiday-absent changes.

-- Overtime hours worked that day (daily workers). Pay = daily_salary / 8 × overtime_hours.
alter table daily_records add column if not exists overtime_hours numeric not null default 0;

-- 'present' or 'absent'. Needed because an absent worker on a 100% holiday is still paid,
-- so daily_pay > 0 no longer means present. Older rows stay null and fall back to daily_pay > 0.
alter table daily_records add column if not exists attendance text
  check (attendance in ('present', 'absent'));
