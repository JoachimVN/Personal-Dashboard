import { config } from 'dotenv';
import { createDatabase } from '../src/db/client.js';

async function inventory(databaseUrl: string) {
  const { client } = createDatabase(databaseUrl, 1);
  try {
    return await client.begin('isolation level repeatable read read only', async (sql) => {
      await sql`set local statement_timeout = '20s'`;
      await sql`set local lock_timeout = '2s'`;
      await sql`set local time zone 'UTC'`;
      const [{ capturedAt }] = await sql<[{ capturedAt: string }]>`
        select statement_timestamp()::text as "capturedAt"
      `;
      const tables = await sql<{ schema: string; name: string; timestampColumn: string | null }[]>`
        select t.table_schema as schema, t.table_name as name, (
          select c.column_name
          from information_schema.columns c
          where c.table_schema = t.table_schema and c.table_name = t.table_name
            and c.data_type = 'timestamp with time zone'
            and c.column_name in ('updated_at', 'recorded_at', 'changed_at', 'played_at', 'at')
          order by array_position(
            array['updated_at', 'recorded_at', 'changed_at', 'played_at', 'at']::text[],
            c.column_name::text
          )
          limit 1
        ) as "timestampColumn"
        from information_schema.tables t
        where t.table_type = 'BASE TABLE'
          and (t.table_schema = 'public'
            or (t.table_schema = 'drizzle' and t.table_name = '__drizzle_migrations'))
        order by t.table_schema, t.table_name
      `;
      if (!tables.some(({ schema, name }) => schema === 'public' && name === 'health_days')) {
        throw new Error('Missing health_days');
      }

      const entries = [];
      for (const { schema, name, timestampColumn } of tables) {
        const newest = timestampColumn ? sql`max(${sql(timestampColumn)})::text` : sql`null::text`;
        const [{ rows, newestAt }] = await sql<[{ rows: string; newestAt: string | null }]>`
          select count(*)::text as rows, ${newest} as "newestAt"
          from ${sql(schema)}.${sql(name)}
        `;
        entries.push({ table: `${schema}.${name}`, rows, timestampColumn, newestAt });
      }
      return { capturedAt, tables: entries };
    });
  } finally {
    await client.end({ timeout: 5 });
  }
}

config({ path: process.env.DOTENV_CONFIG_PATH, quiet: true });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required. Set it in the environment or the dashboard env file.');
  process.exitCode = 1;
} else {
  try {
    const result = await inventory(databaseUrl);
    console.log(JSON.stringify(result, null, 2));
  } catch {
    // Driver errors can include connection details. The inventory never emits them.
    console.error('Database inventory failed. Check database access and confirm dashboard migrations are present.');
    process.exitCode = 1;
  }
}
