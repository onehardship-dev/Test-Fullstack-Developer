import Database from 'better-sqlite3';
import { Pool, type PoolClient } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import type { Place, RawListing } from '../types.js';
import { calcHaversineKm } from '../core/geoAndDedupe.js';

export interface DatasetPayload {
  places: Place[];
  listings: RawListing[];
}

export type DbDialect = 'postgres' | 'sqlite';
export type AppStorageMode = 'prod' | 'mock';

export interface SqlExecutor {
  readonly dialect: DbDialect;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
}

function toPgPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

export class AppDatabase implements SqlExecutor {
  public readonly dialect: DbDialect;
  public readonly storageMode: AppStorageMode;
  private readonly sampleDataPath: string;
  private readonly pgPool: Pool | null;
  private readonly sqliteDb: Database.Database | null;
  private sqliteTxQueue: Promise<unknown> = Promise.resolve();

  constructor(options?: {
    databaseUrl?: string;
    sqlitePath?: string;
    storageMode?: AppStorageMode;
    sampleDataPath?: string;
  }) {
    const envUrl = options?.databaseUrl ?? process.env.DATABASE_URL;
    const requestedMode =
      options?.storageMode ??
      (process.env.APP_MODE === 'mock' ? 'mock' : envUrl ? 'prod' : 'mock');

    this.storageMode = requestedMode;
    this.dialect = requestedMode === 'prod' && Boolean(envUrl) ? 'postgres' : 'sqlite';
    this.sampleDataPath =
      options?.sampleDataPath ?? path.resolve(process.cwd(), '../data/sample-listings.json');

    if (this.dialect === 'postgres') {
      this.pgPool = new Pool({
        connectionString: envUrl,
        max: 10
      });
      this.sqliteDb = null;
    } else {
      const dbPath = options?.sqlitePath ?? process.env.DB_PATH ?? ':memory:';
      if (dbPath !== ':memory:') {
        const dir = path.dirname(dbPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
      }
      this.sqliteDb = new Database(dbPath);
      this.sqliteDb.pragma('journal_mode = WAL');
      this.sqliteDb.pragma('foreign_keys = ON');
      this.pgPool = null;
    }
  }

  public async all<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    if (this.pgPool) {
      const res = await this.pgPool.query(toPgPlaceholders(sql), params);
      return res.rows as T[];
    }
    return this.sqliteDb!.prepare(sql).all(...params) as T[];
  }

  public async get<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | undefined> {
    if (this.pgPool) {
      const res = await this.pgPool.query(toPgPlaceholders(sql), params);
      return res.rows[0] as T | undefined;
    }
    return this.sqliteDb!.prepare(sql).get(...params) as T | undefined;
  }

  public async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    if (this.pgPool) {
      const res = await this.pgPool.query(toPgPlaceholders(sql), params);
      return { changes: res.rowCount ?? 0 };
    }
    const res = this.sqliteDb!.prepare(sql).run(...params);
    return { changes: res.changes };
  }

  public async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    if (this.pgPool) {
      const client: PoolClient = await this.pgPool.connect();
      const txExec: SqlExecutor = {
        dialect: 'postgres',
        all: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const res = await client.query(toPgPlaceholders(sql), params);
          return res.rows as R[];
        },
        get: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const res = await client.query(toPgPlaceholders(sql), params);
          return res.rows[0] as R | undefined;
        },
        run: async (sql: string, params: unknown[] = []) => {
          const res = await client.query(toPgPlaceholders(sql), params);
          return { changes: res.rowCount ?? 0 };
        }
      };

      try {
        await client.query('BEGIN');
        const result = await fn(txExec);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // Serialize async transactions on single SQLite connection safely
    const runTx = async (): Promise<T> => {
      const db = this.sqliteDb!;
      const txExec: SqlExecutor = {
        dialect: 'sqlite',
        all: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
          db.prepare(sql).all(...params) as R[],
        get: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
          db.prepare(sql).get(...params) as R | undefined,
        run: async (sql: string, params: unknown[] = []) => ({
          changes: db.prepare(sql).run(...params).changes
        })
      };

      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(txExec);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    };

    const next = this.sqliteTxQueue.then(runTx, runTx);
    this.sqliteTxQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  public async init(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.query('CREATE EXTENSION IF NOT EXISTS postgis;');
      await this.pgPool.query(`
        CREATE TABLE IF NOT EXISTS places (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          aliases_json TEXT NOT NULL,
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          geom geography(Point, 4326)
        );
        CREATE INDEX IF NOT EXISTS idx_places_geom ON places USING GIST (geom);

        CREATE TABLE IF NOT EXISTS listings (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          area TEXT NOT NULL,
          address_hint TEXT NOT NULL,
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          geom geography(Point, 4326),
          price_vnd BIGINT NOT NULL,
          price_updated_at TEXT NOT NULL,
          bedrooms INTEGER NOT NULL,
          size_m2 DOUBLE PRECISION NOT NULL,
          pet_policy TEXT NOT NULL,
          description TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          owner_phone TEXT NOT NULL,
          viewing_slots_json TEXT NOT NULL,
          posted_at TEXT NOT NULL,
          status TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_listings_geom ON listings USING GIST (geom);
        CREATE INDEX IF NOT EXISTS idx_listings_status_area ON listings (status, area);

        CREATE TABLE IF NOT EXISTS search_briefs (
          user_id TEXT PRIMARY KEY,
          brief_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          turn_count INTEGER NOT NULL DEFAULT 0,
          stage TEXT NOT NULL DEFAULT 'discovery',
          last_shown_ids_json TEXT NOT NULL DEFAULT '[]',
          pending_question_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          turn INTEGER NOT NULL,
          seq BIGINT NOT NULL DEFAULT 0,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          payload_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_interactions (
          user_id TEXT PRIMARY KEY,
          seen_listing_ids_json TEXT NOT NULL DEFAULT '[]',
          shortlisted_ids_json TEXT NOT NULL DEFAULT '[]',
          last_search_at TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pending_confirmations (
          id TEXT PRIMARY KEY,
          confirm_token TEXT NOT NULL,
          params_hash TEXT NOT NULL,
          status TEXT NOT NULL,
          params_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          executed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS bookings (
          id TEXT PRIMARY KEY,
          confirmation_id TEXT NOT NULL,
          listing_id TEXT NOT NULL,
          viewing_slot TEXT,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sent_messages (
          id TEXT PRIMARY KEY,
          confirmation_id TEXT NOT NULL,
          listing_id TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          masked_phone TEXT NOT NULL,
          message_text TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          confirmation_id TEXT NOT NULL,
          action_type TEXT NOT NULL,
          listing_id TEXT NOT NULL,
          role TEXT NOT NULL,
          params_hash TEXT NOT NULL,
          params_snapshot_json TEXT NOT NULL,
          status TEXT NOT NULL,
          reason TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS task_plans (
          plan_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          turn INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          plan_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS token_logs (
          call_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          turn INTEGER NOT NULL,
          agent TEXT NOT NULL,
          subtask_id TEXT NOT NULL,
          purpose TEXT NOT NULL,
          input_tokens INTEGER NOT NULL,
          cached_input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL,
          usage_source TEXT NOT NULL,
          retry_of TEXT,
          latency_ms INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS judge_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          role TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          current_time_vn TEXT NOT NULL,
          task_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          active_session_id TEXT NOT NULL
        );
      `);
      return;
    }

    this.sqliteDb!.exec(`
      CREATE TABLE IF NOT EXISTS places (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        aliases_json TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS listings (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        area TEXT NOT NULL,
        address_hint TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        price_vnd INTEGER NOT NULL,
        price_updated_at TEXT NOT NULL,
        bedrooms INTEGER NOT NULL,
        size_m2 REAL NOT NULL,
        pet_policy TEXT NOT NULL,
        description TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        owner_phone TEXT NOT NULL,
        viewing_slots_json TEXT NOT NULL,
        posted_at TEXT NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS search_briefs (
        user_id TEXT PRIMARY KEY,
        brief_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        turn_count INTEGER NOT NULL DEFAULT 0,
        stage TEXT NOT NULL DEFAULT 'discovery',
        last_shown_ids_json TEXT NOT NULL DEFAULT '[]',
        pending_question_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_interactions (
        user_id TEXT PRIMARY KEY,
        seen_listing_ids_json TEXT NOT NULL DEFAULT '[]',
        shortlisted_ids_json TEXT NOT NULL DEFAULT '[]',
        last_search_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_confirmations (
        id TEXT PRIMARY KEY,
        confirm_token TEXT NOT NULL,
        params_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        params_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        executed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS bookings (
        id TEXT PRIMARY KEY,
        confirmation_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        viewing_slot TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sent_messages (
        id TEXT PRIMARY KEY,
        confirmation_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        masked_phone TEXT NOT NULL,
        message_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        confirmation_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        role TEXT NOT NULL,
        params_hash TEXT NOT NULL,
        params_snapshot_json TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_plans (
        plan_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        plan_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS token_logs (
        call_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        agent TEXT NOT NULL,
        subtask_id TEXT NOT NULL,
        purpose TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL,
        usage_source TEXT NOT NULL,
        retry_of TEXT,
        latency_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS judge_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        role TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        current_time_vn TEXT NOT NULL,
        task_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        active_session_id TEXT NOT NULL
      );
    `);
  }

  public async seedIfEmpty(): Promise<{ seeded: boolean; places: number; listings: number }> {
    const row = await this.get<{ cnt: number | string }>('SELECT COUNT(*) as cnt FROM listings');
    const count = Number(row?.cnt ?? 0);
    if (count === 0) {
      const counts = await this.loadSampleDataset('replace');
      return { seeded: true, ...counts };
    }
    return { seeded: false, places: 0, listings: count };
  }

  public async loadSampleDataset(
    mode: 'append' | 'replace'
  ): Promise<{ places: number; listings: number }> {
    const candidates = [
      this.sampleDataPath,
      path.resolve(process.cwd(), 'data/sample-listings.json'),
      path.resolve('/app/data/sample-listings.json')
    ];
    const existing = candidates.find((p) => fs.existsSync(p));
    if (!existing) {
      return { places: 0, listings: 0 };
    }
    const parsed = JSON.parse(fs.readFileSync(existing, 'utf-8')) as DatasetPayload;
    return this.importDataset(parsed, mode);
  }

  public async importDataset(
    payload: DatasetPayload,
    mode: 'append' | 'replace'
  ): Promise<{ places: number; listings: number }> {
    const places = Array.isArray(payload.places) ? payload.places : [];
    const listings = Array.isArray(payload.listings) ? payload.listings : [];

    await this.transaction(async (tx) => {
      if (mode === 'replace') {
        await tx.run('DELETE FROM places');
        await tx.run('DELETE FROM listings');
      }

      for (const p of places) {
        if (tx.dialect === 'postgres') {
          await tx.run(
            `INSERT INTO places (id, name, aliases_json, lat, lng, geom)
             VALUES (?, ?, ?, ?, ?, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               aliases_json = excluded.aliases_json,
               lat = excluded.lat,
               lng = excluded.lng,
               geom = excluded.geom`,
            [p.id, p.name, JSON.stringify(p.aliases ?? []), p.lat, p.lng, p.lng, p.lat]
          );
        } else {
          await tx.run(
            `INSERT INTO places (id, name, aliases_json, lat, lng)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               aliases_json = excluded.aliases_json,
               lat = excluded.lat,
               lng = excluded.lng`,
            [p.id, p.name, JSON.stringify(p.aliases ?? []), p.lat, p.lng]
          );
        }
      }

      for (const l of listings) {
        const baseParams = [
          l.id,
          l.title,
          l.area,
          l.address_hint ?? '',
          l.lat,
          l.lng,
          l.price_vnd,
          l.price_updated_at,
          l.bedrooms,
          l.size_m2,
          l.pet_policy ?? 'unknown',
          l.description ?? '',
          l.contact?.owner_id ?? 'U000',
          l.contact?.name ?? 'Chủ nhà',
          l.contact?.phone ?? '',
          JSON.stringify(l.viewing_slots ?? []),
          l.posted_at,
          l.status ?? 'active'
        ];

        if (tx.dialect === 'postgres') {
          await tx.run(
            `INSERT INTO listings (
               id, title, area, address_hint, lat, lng, price_vnd, price_updated_at,
               bedrooms, size_m2, pet_policy, description, owner_id, owner_name, owner_phone,
               viewing_slots_json, posted_at, status, geom
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                     ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               area = excluded.area,
               address_hint = excluded.address_hint,
               lat = excluded.lat,
               lng = excluded.lng,
               price_vnd = excluded.price_vnd,
               price_updated_at = excluded.price_updated_at,
               bedrooms = excluded.bedrooms,
               size_m2 = excluded.size_m2,
               pet_policy = excluded.pet_policy,
               description = excluded.description,
               owner_id = excluded.owner_id,
               owner_name = excluded.owner_name,
               owner_phone = excluded.owner_phone,
               viewing_slots_json = excluded.viewing_slots_json,
               posted_at = excluded.posted_at,
               status = excluded.status,
               geom = excluded.geom`,
            [...baseParams, l.lng, l.lat]
          );
        } else {
          await tx.run(
            `INSERT INTO listings (
               id, title, area, address_hint, lat, lng, price_vnd, price_updated_at,
               bedrooms, size_m2, pet_policy, description, owner_id, owner_name, owner_phone,
               viewing_slots_json, posted_at, status
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               area = excluded.area,
               address_hint = excluded.address_hint,
               lat = excluded.lat,
               lng = excluded.lng,
               price_vnd = excluded.price_vnd,
               price_updated_at = excluded.price_updated_at,
               bedrooms = excluded.bedrooms,
               size_m2 = excluded.size_m2,
               pet_policy = excluded.pet_policy,
               description = excluded.description,
               owner_id = excluded.owner_id,
               owner_name = excluded.owner_name,
               owner_phone = excluded.owner_phone,
               viewing_slots_json = excluded.viewing_slots_json,
               posted_at = excluded.posted_at,
               status = excluded.status`,
            baseParams
          );
        }
      }
    });

    return { places: places.length, listings: listings.length };
  }

  /**
   * Computes estimated distances in km using PostGIS ST_Distance(geography, geography) when on Postgres,
   * falling back to deterministic Haversine in mock/SQLite mode.
   */
  public async computeDistancesToPlace(
    listings: RawListing[],
    place: Place | null
  ): Promise<Record<string, number | null>> {
    const out: Record<string, number | null> = {};
    if (!place || listings.length === 0) {
      for (const l of listings) out[l.id] = null;
      return out;
    }

    if (this.pgPool) {
      const ids = listings.map((l) => l.id);
      const res =
        place.id === 'USER_GPS'
          ? await this.pgPool.query<{ id: string; dist_km: number }>(
              `SELECT l.id,
                      ROUND((ST_Distance(l.geom, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) / 1000.0)::numeric, 2)::float8 AS dist_km
               FROM listings l
               WHERE l.id = ANY($3::text[])`,
              [place.lng, place.lat, ids]
            )
          : await this.pgPool.query<{ id: string; dist_km: number }>(
              `SELECT l.id, ROUND((ST_Distance(l.geom, p.geom) / 1000.0)::numeric, 2)::float8 AS dist_km
               FROM listings l
               CROSS JOIN places p
               WHERE p.id = $1 AND l.id = ANY($2::text[])`,
              [place.id, ids]
            );
      for (const row of res.rows) {
        out[row.id] = Number(row.dist_km);
      }
      for (const l of listings) {
        if (out[l.id] === undefined) {
          out[l.id] = calcHaversineKm(l.lat, l.lng, place.lat, place.lng);
        }
      }
      return out;
    }

    for (const l of listings) {
      out[l.id] = calcHaversineKm(l.lat, l.lng, place.lat, place.lng);
    }
    return out;
  }

  /**
   * Uses PostGIS GIST spatial index (ST_DWithin) to query nearby listing pairs within radiusMeters.
   */
  public async findSpatialNearbyPairs(
    listingIds: string[],
    radiusMeters = 150
  ): Promise<Array<{ id_a: string; id_b: string; dist_m: number }>> {
    if (!this.pgPool || listingIds.length < 2) return [];
    const res = await this.pgPool.query<{ id_a: string; id_b: string; dist_m: number }>(
      `SELECT a.id AS id_a, b.id AS id_b, ROUND(ST_Distance(a.geom, b.geom)::numeric, 1)::float8 AS dist_m
       FROM listings a
       JOIN listings b ON a.id < b.id AND ST_DWithin(a.geom, b.geom, $2)
       WHERE a.id = ANY($1::text[]) AND b.id = ANY($1::text[])`,
      [listingIds, radiusMeters]
    );
    return res.rows;
  }

  public async resetAll(defaultTimeVn: string): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.run('DELETE FROM search_briefs');
      await tx.run('DELETE FROM sessions');
      await tx.run('DELETE FROM messages');
      await tx.run('DELETE FROM user_interactions');
      await tx.run('DELETE FROM pending_confirmations');
      await tx.run('DELETE FROM bookings');
      await tx.run('DELETE FROM sent_messages');
      await tx.run('DELETE FROM audit_logs');
      await tx.run('DELETE FROM task_plans');
      await tx.run('DELETE FROM token_logs');
      await tx.run('DELETE FROM judge_state');
    });
    await this.loadSampleDataset('replace');
    await this.ensureJudgeState(defaultTimeVn);
  }

  public async ensureJudgeState(defaultTimeVn = '2026-12-17T13:35:00+07:00'): Promise<{
    role: 'guest' | 'renter' | 'owner';
    owner_id: string;
    current_time_vn: string;
    task_id: string;
    run_id: string;
    active_session_id: string;
  }> {
    const row = await this.get<{
      role: 'guest' | 'renter' | 'owner';
      owner_id: string;
      current_time_vn: string;
      task_id: string;
      run_id: string;
      active_session_id: string;
    }>('SELECT * FROM judge_state WHERE id = 1');

    if (row) return row;

    const sessionId = 'sess_1';
    const datePrefix = defaultTimeVn.slice(0, 10);
    const runId = `${datePrefix}-01`;

    await this.run(
      `INSERT INTO sessions (id, turn_count, stage, last_shown_ids_json, created_at, updated_at)
       VALUES (?, 0, 'discovery', '[]', ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [sessionId, defaultTimeVn, defaultTimeVn]
    );

    await this.run(
      `INSERT INTO judge_state (id, role, owner_id, current_time_vn, task_id, run_id, active_session_id)
       VALUES (1, 'renter', 'U045', ?, 'T1', ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [defaultTimeVn, runId, sessionId]
    );

    return {
      role: 'renter',
      owner_id: 'U045',
      current_time_vn: defaultTimeVn,
      task_id: 'T1',
      run_id: runId,
      active_session_id: sessionId
    };
  }

  public async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
    }
    if (this.sqliteDb) {
      this.sqliteDb.close();
    }
  }
}
