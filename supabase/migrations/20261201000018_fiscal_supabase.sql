-- Segurança das tabelas fiscais (só Supabase; o sufixo _supabase.sql faz o PostgreSQL da VPS e o de teste ignorarem este arquivo).
ALTER TABLE public.config_fiscal ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.config_fiscal;
CREATE POLICY app_wms_total ON public.config_fiscal FOR ALL TO app_wms USING (true) WITH CHECK (true);
ALTER TABLE public.notas_fiscais ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.notas_fiscais;
CREATE POLICY app_wms_total ON public.notas_fiscais FOR ALL TO app_wms USING (true) WITH CHECK (true);
REVOKE ALL ON public.config_fiscal, public.notas_fiscais FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.config_fiscal, public.notas_fiscais TO app_wms;
REVOKE DELETE, TRUNCATE ON public.config_fiscal, public.notas_fiscais FROM app_wms;
