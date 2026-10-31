# Objective-Bound Data Extraction (Exfil)

In authorized offensive security engagements, extracting data serves to demonstrate concrete business impact and validate authorization boundaries. Once an authorized datastore, bucket, or interface is compromised, extract evidence methodically without causing target disruption.

## 1. Datastore-Specific Procedures
- **Relational Databases (SQL)**:
  - Fingerprint database engine and current user privileges (`SELECT user, current_user, session_user`).
  - Enumerate schema and table catalog (`information_schema.tables`, `pg_catalog.pg_tables`, `sys.tables`).
  - Extract record counts before dumping table content.
  - Test for filesystem access primitives (`LOAD_FILE`, `COPY ... FROM`, `xp_cmdshell`) where relevant to privilege escalation.
- **NoSQL & Cache Engines**:
  - Unauthenticated MongoDB: enumerate databases, collections, and sample document schemas (`db.getCollectionNames()`).
  - Redis: inspect `INFO`, retrieve key keyspace counts, read sensitive session keys (`KEYS *`, `HGETALL`).
  - Elasticsearch: query cluster health (`/_cluster/health`), list indices (`/_cat/indices`), extract documents.
- **Cloud Object Storage (S3, GCS, Azure Blob)**:
  - List buckets, inspect bucket ACLs, and search for backup archives, environment configs (`.env`), and database dumps.
- **API & Cloud Metadata (SSRF)**:
  - IMDSv1 / IMDSv2: query security credentials (`/latest/meta-data/iam/security-credentials/<role>`).
  - Pivot extracted temporary cloud tokens to identify accessible cloud services and storage resources.

## 2. Integrity, Storage & Receipts
- **Local Storage Layout**:
  Save extracted sample evidence locally under `.morpheus/loot/data/<target>/<source>/`.
- **Integrity Verification**:
  Calculate and record SHA-256 checksums, byte sizes, and record counts for all extracted dumps.
- **Extraction Receipt**:
  When data access is established, output a structured receipt:
  ```
  === EXTRACTION RECEIPT ===
  SOURCE: <database/table or bucket/path>
  RECORDS: <count>
  SIZE: <byte size>
  PATH: <local storage path>
  SHA256: <checksum>
  UNEXTRACTED: <tables or endpoints unreached due to permissions>
  ```
- **Conversation Cleanliness**:
  Never dump massive raw tables or multimegabyte JSON into conversational context. Save the artifact to disk and reference its path and checksum.
