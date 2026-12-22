-- This migration belongs ONLY to the separate local public precedent database.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE public_precedent_case (
  id text PRIMARY KEY,
  collection text NOT NULL CHECK(collection IN ('dattam_aws_sci','synthetic')),
  country char(2) NOT NULL CHECK(country ~ '^[A-Z]{2}$'),
  jurisdiction text NOT NULL,
  court text NOT NULL,
  neutral_citation text NOT NULL,
  neutral_key text NOT NULL,
  case_id text NOT NULL,
  docket_key text NOT NULL,
  withdrawn_at timestamptz,
  UNIQUE(collection,country,jurisdiction,court,neutral_key),
  CHECK(length(neutral_citation)>0)
);
CREATE TABLE public_precedent_edition (
  id text PRIMARY KEY,
  case_key text NOT NULL REFERENCES public_precedent_case(id) ON DELETE CASCADE,
  language text NOT NULL,
  source_sha256 char(64) NOT NULL,
  text_sha256 char(64) NOT NULL,
  source_url text NOT NULL,
  official_url text,
  dataset_url text NOT NULL,
  metadata_url text NOT NULL,
  source_edition text NOT NULL,
  source_accessed_at date NOT NULL,
  license text NOT NULL,
  attribution text NOT NULL,
  title text NOT NULL,
  bench text NOT NULL,
  bench_status text NOT NULL CHECK(bench_status IN ('dataset-reported','unverified','synthetic')),
  court_level text NOT NULL CHECK(court_level IN ('supreme','high','appellate','trial','other')),
  decision_date date NOT NULL,
  decision_year integer NOT NULL,
  reporter_citation text,
  statutes jsonb NOT NULL,
  topics jsonb NOT NULL,
  pages jsonb NOT NULL,
  total_source_pages integer NOT NULL CHECK(total_source_pages>0),
  source_coverage text NOT NULL CHECK(source_coverage IN ('excerpt','full-text-layer')),
  model_space text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(case_key,language,source_sha256,text_sha256,model_space,source_edition)
);
CREATE UNIQUE INDEX public_precedent_current_edition ON public_precedent_edition(case_key,language) WHERE active;
CREATE INDEX public_precedent_docket ON public_precedent_case(collection,country,docket_key);
CREATE INDEX public_precedent_hierarchy ON public_precedent_case(collection,country,jurisdiction,court);
CREATE INDEX public_precedent_filters ON public_precedent_edition(decision_year,court_level,language,bench) WHERE active;
CREATE TABLE public_precedent_chunk (
  id text PRIMARY KEY,
  edition_id text NOT NULL REFERENCES public_precedent_edition(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  text text NOT NULL,
  spans jsonb NOT NULL,
  citations text[] NOT NULL,
  term_count integer NOT NULL CHECK(term_count>=0),
  embedding vector(384) NOT NULL CHECK(abs(vector_norm(embedding)-1)<=0.005),
  UNIQUE(edition_id,ordinal)
);
CREATE INDEX public_precedent_citations ON public_precedent_chunk USING gin(citations);
CREATE TABLE public_precedent_term (
  chunk_id text NOT NULL REFERENCES public_precedent_chunk(id) ON DELETE CASCADE,
  term text NOT NULL, tf integer NOT NULL CHECK(tf>0),
  PRIMARY KEY(chunk_id,term)
);
CREATE INDEX public_precedent_term_lookup ON public_precedent_term(term,chunk_id);
CREATE TABLE public_precedent_takedown (
  case_key text PRIMARY KEY REFERENCES public_precedent_case(id),
  reason_code text NOT NULL,
  withdrawn_at timestamptz NOT NULL DEFAULT now()
);
