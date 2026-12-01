-- Segurança das tabelas de devolução (só Supabase; o PostgreSQL da VPS e o de teste ignoram este arquivo).
ALTER TABLE public.devolucoes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.devolucoes;
CREATE POLICY app_wms_total ON public.devolucoes FOR ALL TO app_wms USING (true) WITH CHECK (true);
ALTER TABLE public.devolucao_itens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.devolucao_itens;
CREATE POLICY app_wms_total ON public.devolucao_itens FOR ALL TO app_wms USING (true) WITH CHECK (true);
ALTER TABLE public.devolucao_pagamentos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_wms_total ON public.devolucao_pagamentos;
CREATE POLICY app_wms_total ON public.devolucao_pagamentos FOR ALL TO app_wms USING (true) WITH CHECK (true);
REVOKE ALL ON public.devolucoes, public.devolucao_itens, public.devolucao_pagamentos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.devolucoes, public.devolucao_itens, public.devolucao_pagamentos TO app_wms;
REVOKE UPDATE, DELETE, TRUNCATE ON public.devolucoes, public.devolucao_itens, public.devolucao_pagamentos FROM app_wms;
