-- Alanube Colombia — configuración 1:1 por clínica + facturas electrónicas DIAN.
-- Idempotente para AWS RDS. No altera recibos_caja internos ni RIPS/MUV.
-- Nota: historias_clinicas fue eliminada (clinical-sync); historia_clinica_id es UUID
-- soft-reference sin FK.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- a) clinica_alanube_config (1:1 clinicas)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS clinica_alanube_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clinica_id UUID NOT NULL,
    alanube_company_id VARCHAR(80),
    company_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    nit VARCHAR(30),
    dv VARCHAR(2),
    razon_social VARCHAR(450),
    tipo_persona VARCHAR(20),
    regimen_tributario VARCHAR(30),
    responsabilidad_fiscal VARCHAR(200),
    prefijo_fe VARCHAR(10),
    resolucion_numero VARCHAR(50),
    rango_desde INTEGER,
    rango_hasta INTEGER,
    fecha_desde DATE,
    fecha_hasta DATE,
    consecutivo_actual INTEGER NOT NULL DEFAULT 0,
    servicios_salud_excluidos_iva BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS clinica_id UUID;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS alanube_company_id VARCHAR(80);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS company_status VARCHAR(20);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS nit VARCHAR(30);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS dv VARCHAR(2);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS razon_social VARCHAR(450);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS tipo_persona VARCHAR(20);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS regimen_tributario VARCHAR(30);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS responsabilidad_fiscal VARCHAR(200);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS prefijo_fe VARCHAR(10);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS resolucion_numero VARCHAR(50);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS rango_desde INTEGER;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS rango_hasta INTEGER;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS fecha_desde DATE;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS fecha_hasta DATE;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS consecutivo_actual INTEGER;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS servicios_salud_excluidos_iva BOOLEAN;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS direccion_fiscal TEXT;
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS departamento_codigo VARCHAR(2);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS ciudad_codigo VARCHAR(5);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS pais VARCHAR(2);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS email_fiscal VARCHAR(255);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS telefono VARCHAR(30);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS ciiu VARCHAR(10);
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS clinic_canonical_id VARCHAR(255);

UPDATE clinica_alanube_config
   SET company_status = 'PENDING'
 WHERE company_status IS NULL;

UPDATE clinica_alanube_config
   SET consecutivo_actual = 0
 WHERE consecutivo_actual IS NULL;

UPDATE clinica_alanube_config
   SET servicios_salud_excluidos_iva = TRUE
 WHERE servicios_salud_excluidos_iva IS NULL;

ALTER TABLE clinica_alanube_config
  ALTER COLUMN company_status SET DEFAULT 'PENDING';
ALTER TABLE clinica_alanube_config
  ALTER COLUMN consecutivo_actual SET DEFAULT 0;
ALTER TABLE clinica_alanube_config
  ALTER COLUMN servicios_salud_excluidos_iva SET DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinica_alanube_config_clinica_id_fkey'
  ) THEN
    ALTER TABLE clinica_alanube_config
      ADD CONSTRAINT clinica_alanube_config_clinica_id_fkey
      FOREIGN KEY (clinica_id) REFERENCES clinicas(id) ON DELETE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinica_alanube_config_clinica_id_key'
  ) THEN
    ALTER TABLE clinica_alanube_config
      ADD CONSTRAINT clinica_alanube_config_clinica_id_key UNIQUE (clinica_id);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinica_alanube_config_company_status_chk'
  ) THEN
    ALTER TABLE clinica_alanube_config
      ADD CONSTRAINT clinica_alanube_config_company_status_chk
      CHECK (company_status IN ('PENDING', 'ACTIVE', 'SUSPENDED'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinica_alanube_config_tipo_persona_chk'
  ) THEN
    ALTER TABLE clinica_alanube_config
      ADD CONSTRAINT clinica_alanube_config_tipo_persona_chk
      CHECK (tipo_persona IS NULL OR tipo_persona IN ('NATURAL', 'JURIDICA'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinica_alanube_config_regimen_chk'
  ) THEN
    ALTER TABLE clinica_alanube_config
      ADD CONSTRAINT clinica_alanube_config_regimen_chk
      CHECK (
        regimen_tributario IS NULL
        OR regimen_tributario IN ('RST', 'ORDINARIO', 'NO_RESPONSABLE')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_clinica_alanube_config_company
  ON clinica_alanube_config (alanube_company_id)
  WHERE alanube_company_id IS NOT NULL;

COMMENT ON TABLE clinica_alanube_config IS
  'Configuración Alanube e-provider COL v1 por clínica (reseller). Consecutivo FE atómico con FOR UPDATE.';

-- ---------------------------------------------------------------------------
-- b) facturas_electronicas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS facturas_electronicas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clinica_id UUID NOT NULL,
    paciente_id UUID NOT NULL,
    historia_clinica_id UUID,
    recibo_caja_id UUID,
    alanube_invoice_id VARCHAR(80),
    prefijo VARCHAR(10) NOT NULL,
    numero INTEGER NOT NULL,
    cufe VARCHAR(200),
    estado VARCHAR(40) NOT NULL DEFAULT 'PENDING',
    estado_dian VARCHAR(40),
    subtotal NUMERIC(14, 2) NOT NULL DEFAULT 0,
    total_iva NUMERIC(14, 2) NOT NULL DEFAULT 0,
    total NUMERIC(14, 2) NOT NULL DEFAULT 0,
    xml_url TEXT,
    pdf_url TEXT,
    rips_cuv VARCHAR(100),
    payload_enviado JSONB,
    respuesta_alanube JSONB,
    error_mensaje TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS clinica_id UUID;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS paciente_id UUID;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS historia_clinica_id UUID;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS recibo_caja_id UUID;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS alanube_invoice_id VARCHAR(80);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS prefijo VARCHAR(10);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS numero INTEGER;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS cufe VARCHAR(200);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS estado VARCHAR(40);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS estado_dian VARCHAR(40);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS subtotal NUMERIC(14, 2);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS total_iva NUMERIC(14, 2);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS total NUMERIC(14, 2);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS xml_url TEXT;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS pdf_url TEXT;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS zip_url TEXT;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS attached_document_url TEXT;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS rips_cuv VARCHAR(100);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS payload_enviado JSONB;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS respuesta_alanube JSONB;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS error_mensaje TEXT;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE facturas_electronicas SET estado = 'PENDING' WHERE estado IS NULL;
UPDATE facturas_electronicas SET subtotal = 0 WHERE subtotal IS NULL;
UPDATE facturas_electronicas SET total_iva = 0 WHERE total_iva IS NULL;
UPDATE facturas_electronicas SET total = 0 WHERE total IS NULL;

ALTER TABLE facturas_electronicas ALTER COLUMN estado SET DEFAULT 'PENDING';
ALTER TABLE facturas_electronicas ALTER COLUMN subtotal SET DEFAULT 0;
ALTER TABLE facturas_electronicas ALTER COLUMN total_iva SET DEFAULT 0;
ALTER TABLE facturas_electronicas ALTER COLUMN total SET DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'facturas_electronicas_clinica_id_fkey'
  ) THEN
    ALTER TABLE facturas_electronicas
      ADD CONSTRAINT facturas_electronicas_clinica_id_fkey
      FOREIGN KEY (clinica_id) REFERENCES clinicas(id) ON DELETE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'facturas_electronicas_paciente_id_fkey'
  ) THEN
    ALTER TABLE facturas_electronicas
      ADD CONSTRAINT facturas_electronicas_paciente_id_fkey
      FOREIGN KEY (paciente_id) REFERENCES pacientes(id) ON DELETE RESTRICT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'facturas_electronicas_recibo_caja_id_fkey'
  ) THEN
    ALTER TABLE facturas_electronicas
      ADD CONSTRAINT facturas_electronicas_recibo_caja_id_fkey
      FOREIGN KEY (recibo_caja_id) REFERENCES recibos_caja(id) ON DELETE SET NULL;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'facturas_electronicas_clinica_prefijo_numero_key'
  ) THEN
    ALTER TABLE facturas_electronicas
      ADD CONSTRAINT facturas_electronicas_clinica_prefijo_numero_key
      UNIQUE (clinica_id, prefijo, numero);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_facturas_electronicas_cufe_unique
  ON facturas_electronicas (cufe)
  WHERE cufe IS NOT NULL AND btrim(cufe) <> '';

CREATE INDEX IF NOT EXISTS idx_facturas_electronicas_clinica_id
  ON facturas_electronicas (clinica_id);

CREATE INDEX IF NOT EXISTS idx_facturas_electronicas_paciente_id
  ON facturas_electronicas (paciente_id);

CREATE INDEX IF NOT EXISTS idx_facturas_electronicas_estado
  ON facturas_electronicas (estado);

CREATE INDEX IF NOT EXISTS idx_facturas_electronicas_alanube_id
  ON facturas_electronicas (alanube_invoice_id)
  WHERE alanube_invoice_id IS NOT NULL;

COMMENT ON TABLE facturas_electronicas IS
  'Facturas electrónicas DIAN emitidas vía Alanube. Independientes del recibo de caja interno.';
COMMENT ON COLUMN facturas_electronicas.historia_clinica_id IS
  'UUID soft-reference a historia/clinical-sync (sin FK: historias_clinicas eliminada).';
COMMENT ON COLUMN facturas_electronicas.cufe IS
  'CUFE DIAN; listo para vincular FEV-RIPS junto con xml_url.';

-- Ambiente Sandbox vs producción. Conserva la evidencia SETP; no borra filas.
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS ambiente VARCHAR(20);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS alanube_company_id_sandbox VARCHAR(80);
ALTER TABLE clinica_alanube_config ADD COLUMN IF NOT EXISTS technical_key VARCHAR(120);
ALTER TABLE facturas_electronicas ADD COLUMN IF NOT EXISTS ambiente VARCHAR(20);

UPDATE clinica_alanube_config
   SET ambiente = 'sandbox',
       alanube_company_id_sandbox = COALESCE(alanube_company_id_sandbox, alanube_company_id)
 WHERE COALESCE(ambiente, '') = ''
   AND (
     UPPER(BTRIM(COALESCE(prefijo_fe, ''))) = 'SETP'
     OR BTRIM(COALESCE(resolucion_numero, '')) = '18760000001'
   );

UPDATE facturas_electronicas
   SET ambiente = 'sandbox'
 WHERE COALESCE(ambiente, '') = ''
   AND UPPER(BTRIM(COALESCE(prefijo, ''))) = 'SETP';

CREATE INDEX IF NOT EXISTS idx_facturas_electronicas_ambiente
  ON facturas_electronicas (ambiente);
