//! Bases de données connectées comme services : PostgreSQL, MySQL et MariaDB.
//!
//! Chaque table devient des opérations : lire (filtres par égalité), ajouter, modifier et
//! supprimer par clé primaire. Une opération « Requête SQL » exécute une lecture libre dans une
//! transaction en lecture seule. Les écritures passent par la validation humaine (source_write).
//! Les noms de tables et de colonnes sont toujours mis entre guillemets, les valeurs toujours
//! passées en paramètres.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions},
    postgres::{PgConnectOptions, PgPoolOptions},
    Executor, MySqlPool, PgPool, Row,
};
use std::time::Duration;

const MAX_ROWS: i64 = 500;

pub fn is_database(kind: &str) -> bool {
    matches!(kind, "postgres" | "mysql")
}

/// Adresse enregistrée sans mot de passe : postgres://utilisateur@hôte:port/base.
pub fn address(kind: &str, host: &str, port: Option<u16>, database: &str, user: &str) -> Result<String> {
    ensure!(is_database(kind), "Type de base inconnu");
    let host = host.trim();
    ensure!(!host.is_empty() && !host.contains(['/', '@', '?', '#', ' ']), "Hôte invalide");
    ensure!(!database.trim().is_empty() && !user.trim().is_empty(), "Base et utilisateur requis");
    let mut url = reqwest::Url::parse(&format!("{kind}://{host}")).context("Hôte invalide")?;
    url.set_port(Some(port.unwrap_or(if kind == "postgres" { 5432 } else { 3306 })))
        .map_err(|_| anyhow::anyhow!("Port invalide"))?;
    url.set_username(user.trim()).map_err(|_| anyhow::anyhow!("Utilisateur invalide"))?;
    url.set_path(database.trim());
    Ok(url.to_string())
}

struct Target {
    host: String,
    port: u16,
    user: String,
    database: String,
}

fn target(url: &str) -> Result<Target> {
    let u = reqwest::Url::parse(url).context("Adresse de base invalide")?;
    let host = u.host_str().context("Hôte manquant")?.trim_matches(['[', ']']).to_string();
    ensure!(
        !super::discovery::private_host(&host) || super::discovery::private_allowed(),
        "Adresse interne refusée"
    );
    let decode = |s: &str| percent_decode(s);
    Ok(Target {
        host,
        port: u.port().context("Port manquant")?,
        user: decode(u.username()),
        database: decode(u.path().trim_start_matches('/')),
    })
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

enum Pool {
    Pg(PgPool),
    My(MySqlPool),
}

async fn open(kind: &str, url: &str, password: &str) -> Result<Pool> {
    let t = target(url)?;
    let timeout = Duration::from_secs(10);
    Ok(match kind {
        "postgres" => {
            let opts = PgConnectOptions::new()
                .host(&t.host)
                .port(t.port)
                .username(&t.user)
                .password(password)
                .database(&t.database)
                .options([("statement_timeout", "20000")]);
            Pool::Pg(PgPoolOptions::new().max_connections(1).acquire_timeout(timeout).connect_with(opts).await?)
        }
        "mysql" => {
            let opts = MySqlConnectOptions::new()
                .host(&t.host)
                .port(t.port)
                .username(&t.user)
                .password(password)
                .database(&t.database);
            Pool::My(MySqlPoolOptions::new().max_connections(1).acquire_timeout(timeout).connect_with(opts).await?)
        }
        _ => bail!("Type de base inconnu"),
    })
}

impl Pool {
    async fn close(self) {
        match self {
            Pool::Pg(p) => p.close().await,
            Pool::My(p) => p.close().await,
        }
    }
}

fn pg_ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn my_ident(s: &str) -> String {
    format!("`{}`", s.replace('`', "``"))
}

/// Colonnes d'une table (ou de toutes) avec le type et l'appartenance à la clé primaire.
async fn columns(pool: &Pool, table: Option<&str>) -> Result<Vec<(String, String, String, bool)>> {
    let schema = match pool {
        Pool::Pg(_) => "current_schema()",
        Pool::My(_) => "DATABASE()",
    };
    let sql = format!(
        "SELECT CAST(c.table_name AS CHAR(255)) AS t, CAST(c.column_name AS CHAR(255)) AS c, CAST(c.data_type AS CHAR(255)) AS d,
                CAST(CASE WHEN EXISTS (
                    SELECT 1 FROM information_schema.table_constraints tc
                    JOIN information_schema.key_column_usage k
                      ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
                    WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema
                      AND tc.table_name = c.table_name AND k.column_name = c.column_name) THEN 1 ELSE 0 END AS CHAR(1)) AS pk
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
         WHERE c.table_schema = {schema} {}
         ORDER BY c.table_name, c.ordinal_position",
        if table.is_some() { "AND c.table_name = ?" } else { "" }
    );
    let rows: Vec<(String, String, String, String)> = match pool {
        Pool::Pg(p) => {
            let sql = sql.replace("CHAR(255)", "TEXT").replace("CHAR(1)", "TEXT").replace('?', "$1");
            let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.clone()));
            if let Some(t) = table {
                q = q.bind(t);
            }
            q.fetch_all(p).await?.iter().map(|r| (r.get(0), r.get(1), r.get(2), r.get(3))).collect()
        }
        Pool::My(p) => {
            let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.clone()));
            if let Some(t) = table {
                q = q.bind(t);
            }
            q.fetch_all(p).await?.iter().map(|r| (r.get(0), r.get(1), r.get(2), r.get(3))).collect()
        }
    };
    Ok(rows.into_iter().map(|(t, c, d, pk)| (t, c, d, pk == "1")).collect())
}

/// Opérations proposées par la base : 4 par table, plus la requête SQL en lecture.
pub async fn discover(kind: &str, url: &str, password: &str) -> Result<Vec<Value>> {
    let pool = open(kind, url, password).await.map_err(|e| anyhow::anyhow!("connexion à la base impossible : {e}"))?;
    let cols = columns(&pool, None).await;
    pool.close().await;
    let cols = cols?;
    let mut items = vec![json!({
        "id": "db:sql", "kind": "action", "name": "Requête SQL (lecture)", "access": "read",
        "description": "SELECT libre, exécuté en lecture seule, 500 lignes au plus.", "fields": ["sql"],
    })];
    let mut tables: Vec<(String, Vec<String>, Vec<String>)> = vec![];
    for (t, c, _, pk) in cols {
        if tables.last().map(|x| &x.0) != Some(&t) {
            tables.push((t.clone(), vec![], vec![]));
        }
        let last = tables.last_mut().unwrap();
        last.1.push(c.clone());
        if pk {
            last.2.push(c);
        }
    }
    ensure!(tables.len() <= 400, "Plus de 400 tables : base trop grande pour être connectée en entier");
    for (t, cols, keys) in &tables {
        let mut limit = cols.clone();
        limit.push("limite".into());
        items.push(json!({"id": format!("db:read:{t}"), "kind": "action", "name": format!("Lire {t}"), "access": "read",
            "description": "Lignes dont les champs donnés sont égaux. Sans champ : les premières lignes.", "fields": limit}));
        items.push(json!({"id": format!("db:insert:{t}"), "kind": "action", "name": format!("Ajouter dans {t}"), "access": "write",
            "description": "Ajoute une ligne avec les champs donnés.", "fields": cols}));
        if !keys.is_empty() {
            items.push(json!({"id": format!("db:update:{t}"), "kind": "action", "name": format!("Modifier {t}"), "access": "write",
                "description": format!("Modifie la ligne désignée par {}.", keys.join(", ")), "fields": cols}));
            items.push(json!({"id": format!("db:delete:{t}"), "kind": "action", "name": format!("Supprimer dans {t}"), "access": "write",
                "description": format!("Supprime la ligne désignée par {}.", keys.join(", ")), "fields": keys}));
        }
    }
    Ok(items)
}

fn bind_my<'q>(
    q: sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments>,
    v: &Value,
) -> sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments> {
    match v {
        Value::Null => q.bind(None::<String>),
        Value::Bool(b) => q.bind(*b),
        Value::Number(n) if n.is_i64() => q.bind(n.as_i64()),
        Value::Number(n) if n.is_u64() => q.bind(n.as_u64()),
        Value::Number(n) => q.bind(n.as_f64()),
        Value::String(s) => q.bind(s.clone()),
        other => q.bind(other.to_string()),
    }
}

fn limit_of(args: &mut Map<String, Value>) -> Result<i64> {
    let n = match args.remove("limite") {
        None | Some(Value::Null) => 100,
        Some(v) => v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()).context("limite : nombre attendu")?,
    };
    Ok(n.clamp(1, MAX_ROWS))
}

fn read_only_sql(sql: &str) -> Result<String> {
    let sql = sql.trim().trim_end_matches(';').trim();
    ensure!(!sql.is_empty(), "Champ « sql » vide");
    ensure!(!sql.contains(';'), "Une seule requête à la fois");
    let head = sql.split_whitespace().next().unwrap_or_default().to_ascii_lowercase();
    ensure!(matches!(head.as_str(), "select" | "with"), "Seules les lectures (SELECT) sont permises ici");
    Ok(sql.to_string())
}

/// Exécute une opération découverte par `discover`.
pub async fn call(kind: &str, url: &str, password: &str, id: &str, mut args: Map<String, Value>) -> Result<Value> {
    let (op, table) = match id.strip_prefix("db:") {
        Some("sql") => ("sql", ""),
        Some(rest) => rest.split_once(':').context("Opération de base inconnue")?,
        None => bail!("Opération de base inconnue"),
    };
    let pool = open(kind, url, password).await.map_err(|e| anyhow::anyhow!("connexion à la base impossible : {e}"))?;
    let result = run(&pool, op, table, &mut args).await;
    pool.close().await;
    result
}

async fn run(pool: &Pool, op: &str, table: &str, args: &mut Map<String, Value>) -> Result<Value> {
    if op == "sql" {
        let sql = read_only_sql(args.get("sql").and_then(Value::as_str).unwrap_or_default())?;
        return match pool {
            Pool::Pg(p) => {
                let mut tx = p.begin().await?;
                tx.execute("SET TRANSACTION READ ONLY").await?;
                let wrapped = format!("SELECT coalesce(json_agg(q), '[]'::json) FROM (SELECT * FROM ({sql}) s LIMIT {MAX_ROWS}) q");
                let v: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(wrapped)).fetch_one(&mut *tx).await?;
                tx.rollback().await?;
                Ok(v)
            }
            Pool::My(p) => {
                let mut conn = p.acquire().await?;
                conn.execute("SET SESSION TRANSACTION READ ONLY").await?;
                conn.execute("START TRANSACTION READ ONLY").await?;
                let described = (&mut *conn).describe(sqlx::SqlSafeStr::into_sql_str(sqlx::AssertSqlSafe(sql.clone()))).await?;
                let pairs: Vec<String> = described
                    .columns()
                    .iter()
                    .map(|c| format!("'{}', q.{}", sqlx::Column::name(c).replace('\'', "''"), my_ident(sqlx::Column::name(c))))
                    .collect();
                ensure!(!pairs.is_empty(), "La requête ne renvoie aucune colonne");
                let wrapped = format!("SELECT JSON_OBJECT({}) FROM ({sql}) q LIMIT {MAX_ROWS}", pairs.join(", "));
                let rows: Vec<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(wrapped)).fetch_all(&mut *conn).await?;
                conn.execute("ROLLBACK").await?;
                Ok(Value::Array(rows))
            }
        };
    }
    let cols = columns(pool, Some(table)).await?;
    ensure!(!cols.is_empty(), "Table « {table} » introuvable");
    let limit = if op == "read" { limit_of(args)? } else { 0 };
    for key in args.keys() {
        ensure!(cols.iter().any(|c| &c.1 == key), "Colonne « {key} » absente de {table}");
    }
    let keys: Vec<&str> = cols.iter().filter(|c| c.3).map(|c| c.1.as_str()).collect();
    if matches!(op, "update" | "delete") {
        ensure!(!keys.is_empty(), "Table sans clé primaire : modification refusée");
        for k in &keys {
            ensure!(args.get(*k).is_some_and(|v| !v.is_null()), "Champ « {k} » requis pour désigner la ligne");
        }
    }
    let set: Vec<&String> = args.keys().filter(|k| !keys.contains(&k.as_str())).collect();
    match op {
        "insert" => ensure!(!args.is_empty(), "Aucun champ à ajouter"),
        "update" => ensure!(!set.is_empty(), "Aucun champ à modifier"),
        "read" | "delete" => {}
        _ => bail!("Opération de base inconnue"),
    }
    match pool {
        Pool::Pg(p) => {
            let t = pg_ident(table);
            let record = format!("json_populate_record(null::{t}, $1::json)");
            let filter = |names: &[&str]| -> String {
                if names.is_empty() {
                    "true".into()
                } else {
                    names.iter().map(|c| format!("x.{0} IS NOT DISTINCT FROM r.{0}", pg_ident(c))).collect::<Vec<_>>().join(" AND ")
                }
            };
            let sql = match op {
                "read" => {
                    let names: Vec<&str> = args.keys().map(String::as_str).collect();
                    format!("SELECT coalesce(json_agg(q), '[]'::json) FROM (SELECT x.* FROM {t} x, {record} r WHERE {} LIMIT {limit}) q", filter(&names))
                }
                "insert" => {
                    let names: Vec<String> = args.keys().map(|c| pg_ident(c)).collect();
                    format!("WITH w AS (INSERT INTO {t} ({0}) SELECT {0} FROM {record} RETURNING *) SELECT coalesce(json_agg(w), '[]'::json) FROM w", names.join(", "))
                }
                "update" => {
                    let assign: Vec<String> = set.iter().map(|c| format!("{0} = r.{0}", pg_ident(c))).collect();
                    format!("WITH w AS (UPDATE {t} x SET {} FROM {record} r WHERE {} RETURNING x.*) SELECT coalesce(json_agg(w), '[]'::json) FROM w", assign.join(", "), filter(&keys))
                }
                _ => format!("WITH w AS (DELETE FROM {t} x USING {record} r WHERE {} RETURNING x.*) SELECT coalesce(json_agg(w), '[]'::json) FROM w", filter(&keys)),
            };
            let rows: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(sql)).bind(Value::Object(args.clone())).fetch_one(p).await?;
            Ok(if op == "read" { rows } else { json!({ "lignes": rows }) })
        }
        Pool::My(p) => {
            let t = my_ident(table);
            match op {
                "read" => {
                    let pairs: Vec<String> = cols.iter().map(|c| format!("'{}', {}", c.1.replace('\'', "''"), my_ident(&c.1))).collect();
                    let filter: Vec<String> = args.keys().map(|c| format!("{} <=> ?", my_ident(c))).collect();
                    let sql = format!(
                        "SELECT JSON_OBJECT({}) FROM {t} WHERE {} LIMIT {limit}",
                        pairs.join(", "),
                        if filter.is_empty() { "TRUE".into() } else { filter.join(" AND ") }
                    );
                    let mut q = sqlx::query_scalar::<_, Value>(sqlx::AssertSqlSafe(sql));
                    for v in args.values() {
                        q = match v {
                            Value::Null => q.bind(None::<String>),
                            Value::Bool(b) => q.bind(*b),
                            Value::Number(n) if n.is_i64() => q.bind(n.as_i64()),
                            Value::Number(n) => q.bind(n.as_f64()),
                            Value::String(s) => q.bind(s.clone()),
                            other => q.bind(other.to_string()),
                        };
                    }
                    Ok(Value::Array(q.fetch_all(p).await?))
                }
                _ => {
                    let (sql, order): (String, Vec<&str>) = match op {
                        "insert" => {
                            let names: Vec<String> = args.keys().map(|c| my_ident(c)).collect();
                            let marks = vec!["?"; names.len()].join(", ");
                            (format!("INSERT INTO {t} ({}) VALUES ({marks})", names.join(", ")), args.keys().map(String::as_str).collect())
                        }
                        "update" => {
                            let assign: Vec<String> = set.iter().map(|c| format!("{} = ?", my_ident(c))).collect();
                            let filter: Vec<String> = keys.iter().map(|c| format!("{} = ?", my_ident(c))).collect();
                            let mut order: Vec<&str> = set.iter().map(|s| s.as_str()).collect();
                            order.extend(keys.iter().copied());
                            (format!("UPDATE {t} SET {} WHERE {}", assign.join(", "), filter.join(" AND ")), order)
                        }
                        _ => {
                            let filter: Vec<String> = keys.iter().map(|c| format!("{} = ?", my_ident(c))).collect();
                            (format!("DELETE FROM {t} WHERE {}", filter.join(" AND ")), keys.clone())
                        }
                    };
                    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
                    for name in order {
                        q = bind_my(q, &args[name]);
                    }
                    let done = q.execute(p).await?;
                    Ok(json!({ "lignesTouchées": done.rows_affected(), "dernierIdentifiant": done.last_insert_id() }))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_hides_nothing_secret() {
        let a = address("postgres", "db.exemple.fr", None, "ventes", "lecteur").unwrap();
        assert_eq!(a, "postgres://lecteur@db.exemple.fr:5432/ventes");
        assert!(address("mysql", "a/b", None, "x", "y").is_err());
        assert_eq!(target(&address("mysql", "db.exemple.fr", Some(3307), "b d", "é").unwrap()).unwrap().database, "b d");
    }

    #[test]
    fn only_reads_in_free_sql() {
        assert!(read_only_sql("select 1;").is_ok());
        assert!(read_only_sql("delete from t").is_err());
        assert!(read_only_sql("select 1; drop table t").is_err());
    }

    #[test]
    fn identifiers_are_quoted() {
        assert_eq!(pg_ident("a\"b"), "\"a\"\"b\"");
        assert_eq!(my_ident("a`b"), "`a``b`");
    }
}
