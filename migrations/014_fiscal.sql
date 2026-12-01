-- Nota fiscal (Focus NFe): dados fiscais do produto, endereço estruturado do cliente (NF-e), configuração e notas emitidas.
-- Manter igual a supabase/migrations/20261201000017_fiscal.sql (PostgreSQL).
ALTER TABLE produtos ADD COLUMN cfop TEXT;
ALTER TABLE produtos ADD COLUMN csosn TEXT;
ALTER TABLE produtos ADD COLUMN origem INTEGER CHECK (origem IS NULL OR origem BETWEEN 0 AND 8);
ALTER TABLE produtos ADD COLUMN cest TEXT;

ALTER TABLE clientes ADD COLUMN end_logradouro TEXT;
ALTER TABLE clientes ADD COLUMN end_numero TEXT;
ALTER TABLE clientes ADD COLUMN end_bairro TEXT;
ALTER TABLE clientes ADD COLUMN end_municipio TEXT;
ALTER TABLE clientes ADD COLUMN end_uf TEXT;
ALTER TABLE clientes ADD COLUMN end_cep TEXT;

CREATE TABLE config_fiscal (
  id                    INTEGER PRIMARY KEY CHECK (id = 1),
  ambiente              TEXT NOT NULL DEFAULT 'HOMOLOGACAO' CHECK (ambiente IN ('HOMOLOGACAO','PRODUCAO')),
  token_homologacao_enc TEXT,
  token_producao_enc    TEXT,
  cfop_padrao           TEXT NOT NULL DEFAULT '5102',
  csosn_padrao          TEXT NOT NULL DEFAULT '102',
  origem_padrao         INTEGER NOT NULL DEFAULT 0 CHECK (origem_padrao BETWEEN 0 AND 8),
  emitir_automatico     INTEGER NOT NULL DEFAULT 0 CHECK (emitir_automatico IN (0, 1)),
  certificado_ok        INTEGER NOT NULL DEFAULT 0 CHECK (certificado_ok IN (0, 1)),
  certificado_validade  TEXT,
  credenciado_ok        INTEGER NOT NULL DEFAULT 0 CHECK (credenciado_ok IN (0, 1)),
  csc_ok                INTEGER NOT NULL DEFAULT 0 CHECK (csc_ok IN (0, 1)),
  anotacoes             TEXT,
  atualizado_em         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE notas_fiscais (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id      INTEGER NOT NULL REFERENCES vendas(id),
  modelo        TEXT NOT NULL CHECK (modelo IN ('NFCE','NFE')),
  ambiente      TEXT NOT NULL CHECK (ambiente IN ('HOMOLOGACAO','PRODUCAO')),
  ref           TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL CHECK (status IN ('PROCESSANDO','AUTORIZADA','REJEITADA','CANCELADA','ERRO')),
  chave         TEXT,
  numero        TEXT,
  serie         TEXT,
  mensagem      TEXT,
  danfe_url     TEXT,
  xml_url       TEXT,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  criada_em     INTEGER NOT NULL,
  atualizada_em INTEGER NOT NULL,
  cancelada_em  INTEGER,
  justificativa TEXT
);
CREATE INDEX idx_notas_venda ON notas_fiscais(venda_id);
-- no máximo uma nota valendo (ou em andamento) por venda
CREATE UNIQUE INDEX uq_nota_ativa ON notas_fiscais(venda_id) WHERE status IN ('PROCESSANDO','AUTORIZADA');
CREATE TRIGGER trg_notas_no_delete BEFORE DELETE ON notas_fiscais BEGIN SELECT RAISE(ABORT, 'nota fiscal e imutavel'); END;
