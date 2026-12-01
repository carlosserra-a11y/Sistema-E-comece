-- Devolução parcial de venda concluída: o que voltou, para onde foi e por onde o dinheiro saiu. Só se insere.
-- Manter igual a supabase/migrations/20261201000015_devolucoes.sql (PostgreSQL).
CREATE TABLE devolucoes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  venda_id       INTEGER NOT NULL REFERENCES vendas(id),
  caixa_id       INTEGER REFERENCES caixas(id),     -- gaveta de onde saiu o dinheiro (se houve dinheiro)
  ts             INTEGER NOT NULL,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  motivo         TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos >= 0)
);
CREATE INDEX idx_devolucoes_venda ON devolucoes(venda_id);
CREATE INDEX idx_devolucoes_ts ON devolucoes(ts);

CREATE TABLE devolucao_itens (
  id             INTEGER PRIMARY KEY,
  devolucao_id   INTEGER NOT NULL REFERENCES devolucoes(id),
  venda_item_id  INTEGER NOT NULL REFERENCES venda_itens(id),
  qtd            INTEGER NOT NULL CHECK (qtd > 0),
  destino        TEXT NOT NULL CHECK (destino IN ('ESTOQUE','AVARIA','SERVICO'))
);
CREATE INDEX idx_devolucao_itens_devolucao ON devolucao_itens(devolucao_id);
CREATE INDEX idx_devolucao_itens_item ON devolucao_itens(venda_item_id);

CREATE TABLE devolucao_pagamentos (
  id             INTEGER PRIMARY KEY,
  devolucao_id   INTEGER NOT NULL REFERENCES devolucoes(id),
  forma          TEXT NOT NULL CHECK (forma IN ('DINHEIRO','PIX','DEBITO','CREDITO')),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0)
);
CREATE INDEX idx_devolucao_pag_devolucao ON devolucao_pagamentos(devolucao_id);

CREATE TRIGGER trg_devolucoes_no_update BEFORE UPDATE ON devolucoes BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
CREATE TRIGGER trg_devolucoes_no_delete BEFORE DELETE ON devolucoes BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
CREATE TRIGGER trg_devolucao_itens_no_update BEFORE UPDATE ON devolucao_itens BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
CREATE TRIGGER trg_devolucao_itens_no_delete BEFORE DELETE ON devolucao_itens BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
CREATE TRIGGER trg_devolucao_pag_no_update BEFORE UPDATE ON devolucao_pagamentos BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
CREATE TRIGGER trg_devolucao_pag_no_delete BEFORE DELETE ON devolucao_pagamentos BEGIN SELECT RAISE(ABORT, 'devolucao e imutavel'); END;
