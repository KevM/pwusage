-- Migration: add_vehicle_soc_unclamped
-- Created at: 2026-12-09T04:35:00.000Z
--
-- Store the unclamped SoC trajectory alongside the clamped [0, 100] display soc_pct on
-- VehicleSocSnapshot so driving deductions that go below 0% before an unconfirmed home charge
-- is reconciled do not permanently discard part of the driving deficit.

ALTER TABLE "VehicleSocSnapshot"
  ADD COLUMN IF NOT EXISTS unclamped_soc_pct DOUBLE PRECISION;
