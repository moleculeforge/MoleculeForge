-- MoleculeForge game server: the eleven tables of docs/GAME_UPGRADE_SPEC_LOCKED.md, section 8.1.
-- PostgreSQL runs this file as it is; server/src/adapters/schema.ts translates it for SQLite.
-- Additions to the specification are marked (+) or are indexes. certificate_verify_token is wider than
-- the VARCHAR(160) given there, because BASE64URL(payload) + "." + BASE64URL(signature) does not fit.

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chemist_handle VARCHAR(32) UNIQUE NOT NULL,
    handle_skeleton VARCHAR(64) UNIQUE NOT NULL, -- (+) lookalike handles share a skeleton, so only one can exist
    email VARCHAR(255) UNIQUE NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    password_hash TEXT,
    oauth_provider VARCHAR(32),
    oauth_subject VARCHAR(128),
    school_tag VARCHAR(120),
    preferred_lang CHAR(2) NOT NULL DEFAULT 'TH',
    preferred_theme VARCHAR(32) NOT NULL DEFAULT 'quantum-midnight',
    preferred_calc_mode VARCHAR(16) NOT NULL DEFAULT 'VISUAL',
    equipped_frame VARCHAR(64) NOT NULL DEFAULT 'DEFAULT',
    equipped_atom_skin VARCHAR(64) NOT NULL DEFAULT 'DEFAULT_CPK',
    equipped_title VARCHAR(64),
    cozy_stardust INTEGER NOT NULL DEFAULT 0 CHECK (cozy_stardust >= 0),
    laureate_top10_count INTEGER NOT NULL DEFAULT 0 CHECK (laureate_top10_count >= 0),
    lab_layout_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_school ON users(school_tag);

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_family_id UUID NOT NULL,
    token_sha256 CHAR(64) UNIQUE NOT NULL,
    is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_family ON auth_refresh_tokens(token_family_id);

CREATE TABLE IF NOT EXISTS workspace_challenge_nonces (
    nonce_token VARCHAR(96) PRIMARY KEY,
    user_or_guest_id VARCHAR(96) NOT NULL,
    game_mode VARCHAR(24) NOT NULL,
    server_issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    invalid_retries INTEGER NOT NULL DEFAULT 0, -- (+) counted by the server
    hints_used INTEGER NOT NULL DEFAULT 0,      -- (+)
    calc_attempts INTEGER NOT NULL DEFAULT 0,   -- (+) wrong Pro answers
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb -- (+) one-time codes, reset links, OAuth state, guest results
);
CREATE INDEX IF NOT EXISTS idx_nonce_owner ON workspace_challenge_nonces(user_or_guest_id, game_mode);

CREATE TABLE IF NOT EXISTS monthly_seasons (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    season_code CHAR(7) UNIQUE NOT NULL, -- 'YYYY-MM' (Asia/Bangkok UTC+7)
    theme_title_th TEXT NOT NULL,
    theme_title_en TEXT NOT NULL,
    featured_molecule_hash VARCHAR(256),
    featured_by_handle VARCHAR(32),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' -- ACTIVE, AUDITING, CLOSED
);

CREATE TABLE IF NOT EXISTS molecules_catalog (
    canonical_hash VARCHAR(256) PRIMARY KEY,
    canonical_aliases_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    molecular_formula VARCHAR(64) NOT NULL,
    common_name_th TEXT NOT NULL,
    common_name_en TEXT NOT NULL,
    iupac_name TEXT NOT NULL,
    difficulty_band SMALLINT NOT NULL CHECK (difficulty_band BETWEEN 1 AND 10),
    base_max_score SMALLINT NOT NULL CHECK (base_max_score BETWEEN 1 AND 1000),
    living_reaction_type VARCHAR(32) NOT NULL,
    album_code VARCHAR(64),
    benchmark_metrics_json JSONB NOT NULL,
    codex_content_json JSONB NOT NULL,
    top_chemist_tip_json JSONB
);

CREATE TABLE IF NOT EXISTS user_codex_unlocks (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    canonical_hash VARCHAR(256) NOT NULL,
    molecular_formula VARCHAR(64) NOT NULL,
    all_time_best_score SMALLINT NOT NULL CHECK (all_time_best_score BETWEEN 1 AND 1000),
    total_times_built INTEGER NOT NULL DEFAULT 1,
    first_discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, canonical_hash)
);

CREATE TABLE IF NOT EXISTS user_syntheses_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id UUID NOT NULL REFERENCES monthly_seasons(id) ON DELETE CASCADE,
    canonical_hash VARCHAR(256) NOT NULL,
    game_mode VARCHAR(24) NOT NULL,
    calc_mode VARCHAR(16) NOT NULL,
    earned_score SMALLINT NOT NULL CHECK (earned_score BETWEEN 1 AND 1000),
    ranked_delta_added SMALLINT NOT NULL CHECK (ranked_delta_added BETWEEN 0 AND 1000),
    first_try_calc_passed BOOLEAN NOT NULL,
    hints_used SMALLINT NOT NULL DEFAULT 0,
    server_measured_elapsed_ms INTEGER NOT NULL,
    challenge_nonce VARCHAR(96) UNIQUE NOT NULL REFERENCES workspace_challenge_nonces(nonce_token),
    synthesized_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_user ON user_syntheses_audit_log(user_id, game_mode, synthesized_at);

CREATE TABLE IF NOT EXISTS user_season_molecule_best (
    season_id UUID NOT NULL REFERENCES monthly_seasons(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    canonical_hash VARCHAR(256) NOT NULL,
    best_score SMALLINT NOT NULL CHECK (best_score BETWEEN 1 AND 1000),
    synthesis_count INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (season_id, user_id, canonical_hash)
);

CREATE TABLE IF NOT EXISTS season_leaderboard_scores (
    season_id UUID NOT NULL REFERENCES monthly_seasons(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_division VARCHAR(24) NOT NULL DEFAULT 'APPRENTICE',
    is_first_month_rookie BOOLEAN NOT NULL DEFAULT FALSE,
    total_ranked_score INTEGER NOT NULL DEFAULT 0,
    highest_single_mol_score SMALLINT NOT NULL DEFAULT 0,
    first_try_calc_correct INTEGER NOT NULL DEFAULT 0,
    total_calc_attempts INTEGER NOT NULL DEFAULT 0,
    avg_first_try_calc_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00,
    unique_molecules_count INTEGER NOT NULL DEFAULT 0,
    rare_band6_plus_count INTEGER NOT NULL DEFAULT 0,
    story_quests_completed SMALLINT NOT NULL DEFAULT 0,
    daily_mystery_streak SMALLINT NOT NULL DEFAULT 0,
    personal_pass_tier SMALLINT NOT NULL DEFAULT 0,
    last_score_reached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (season_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lb_ranking_order ON season_leaderboard_scores (
    season_id, total_ranked_score DESC, highest_single_mol_score DESC,
    avg_first_try_calc_pct DESC, unique_molecules_count DESC, last_score_reached_at ASC
);

CREATE TABLE IF NOT EXISTS user_season_rewards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    season_id UUID NOT NULL REFERENCES monthly_seasons(id),
    user_id UUID NOT NULL REFERENCES users(id),
    final_global_rank INTEGER,
    reward_key VARCHAR(64) NOT NULL,
    medal_code VARCHAR(64),
    certificate_verify_token VARCHAR(640) UNIQUE,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reward_once ON user_season_rewards(season_id, user_id, reward_key);
CREATE INDEX IF NOT EXISTS idx_reward_user ON user_season_rewards(user_id);

CREATE TABLE IF NOT EXISTS school_monthly_honour_scores (
    season_id UUID NOT NULL REFERENCES monthly_seasons(id) ON DELETE CASCADE,
    school_tag VARCHAR(120) NOT NULL,
    active_students_count INTEGER NOT NULL DEFAULT 0,
    total_school_score BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (season_id, school_tag)
);
