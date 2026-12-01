-- Maquininha Mercado Pago Point: configuração (token cifrado) e cobranças no cartão.
-- Manter igual a supabase/migrations/20261201000019_maquininha.sql (PostgreSQL).
CREATE TABLE config_maquininha (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  token_enc     TEXT,
  terminal_id   TEXT,
  ativo         INTEGER NOT NULL DEFAULT 0 CHECK (ativo IN (0, 1)),
  atualizado_em INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE cobrancas_maquininha (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ref            TEXT NOT NULL UNIQUE,
  order_id       TEXT UNIQUE,
  forma          TEXT NOT NULL CHECK (forma IN ('DEBITO','CREDITO')),
  parcelas       INTEGER NOT NULL DEFAULT 1 CHECK (parcelas BETWEEN 1 AND 12),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  status         TEXT NOT NULL CHECK (status IN ('CRIADA','NO_TERMINAL','CANCELANDO','APROVADA','RECUSADA','CANCELADA','EXPIRADA','ESTORNANDO','ESTORNADA','ERRO')),
  mensagem       TEXT,
  terminal_id    TEXT NOT NULL,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  caixa_id       INTEGER REFERENCES caixas(id),
  venda_id       INTEGER REFERENCES vendas(id),
  criada_em      INTEGER NOT NULL,
  atualizada_em  INTEGER NOT NULL
);
CREATE INDEX idx_cobr_venda ON cobrancas_maquininha(venda_id);
CREATE INDEX idx_cobr_user ON cobrancas_maquininha(user_id);
-- uma cobrança aberta por maquininha: o terminal só atende um cartão por vez
CREATE UNIQUE INDEX uq_cobranca_aberta ON cobrancas_maquininha(terminal_id) WHERE status IN ('CRIADA','NO_TERMINAL','CANCELANDO');
CREATE TRIGGER trg_cobr_no_delete BEFORE DELETE ON cobrancas_maquininha BEGIN SELECT RAISE(ABORT, 'cobranca da maquininha e imutavel'); END;
