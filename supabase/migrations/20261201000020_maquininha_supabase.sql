-- Segurança das tabelas da maquininha (só Supabase; o sufixo _supabase.sql faz o PostgreSQL da VPS e o de teste ignorarem este arquivo).
ALTER TABLE public.config_maquininha ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.config_maquininha;
CREATE POLICY app_wms_total ON public.config_maquininha FOR ALL TO app_wms USING (true) WITH CHECK (true);
ALTER TABLE public.cobrancas_maquininha ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.cobrancas_maquininha;
CREATE POLICY app_wms_total ON public.cobrancas_maquininha FOR ALL TO app_wms USING (true) WITH CHECK (true);
REVOKE ALL ON public.config_maquininha, public.cobrancas_maquininha FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.config_maquininha, public.cobrancas_maquininha TO app_wms;
REVOKE DELETE, TRUNCATE ON public.config_maquininha, public.cobrancas_maquininha FROM app_wms;
