# Cloud Infrastructure & Container Security Guide

This domain guide provides operational instructions for auditing cloud environments (AWS, GCP, Azure), container engines (Docker, containerd), and container orchestration platforms (Kubernetes).

## 1. Phase 1: Cloud Provider Identification & Instance Metadata
- **Cloud Provider Recognition**:
  - AWS: Hostname patterns (`*.compute.amazonaws.com`), AMI ID in error messages, headers (`x-amz-request-id`).
  - GCP: IP WHOIS owned by Google Cloud, internal DNS (`*.google.internal`), metadata endpoints.
  - Azure: Hostname patterns (`*.cloudapp.azure.com`, `*.trafficmanager.net`), headers (`x-ms-request-id`).
- **Metadata Services (IMDS) Evaluation**:
  - AWS IMDSv1 vs IMDSv2:
    - Test direct `GET http://169.254.169.254/latest/meta-data/`.
    - If blocked with 401/403, attempt IMDSv2 session token acquisition:
      `PUT http://169.254.169.254/latest/api/token` with header `X-aws-ec2-metadata-token-ttl-seconds: 21600`.
    - Extract IAM instance profile credentials: `/latest/meta-data/iam/security-credentials/<role-name>`.
    - Inspect user-data for bootstrap secrets: `/latest/user-data`.
  - GCP Metadata API:
    - Send request to `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token` with required header `Metadata-Flavor: Google`.
  - Azure Instance Metadata Service:
    - Send request to `http://169.254.169.254/metadata/instance?api-version=2021-02-01` with required header `Metadata: true`.

## 2. Phase 2: Cloud Storage & Resource Boundary Probing
- **Object Storage Buckets (S3, GCS, Azure Blob)**:
  - Enumerate bucket names derived from company and project naming schemes (`target-backup`, `target-assets`, `target-prod-data`).
  - Test public read and write ACLs using anonymous or authenticated client requests:
    - Check if `GET https://<bucket>.s3.amazonaws.com/` returns ListBucket XML.
    - Check for exposed database backups (`.sql`, `.dump`), environment files (`.env`), or private SSH keys.
- **Pre-signed URL Flaws**:
  - Inspect URL expiration timestamps (`X-Amz-Expires`). Look for indefinite or overly broad token lifetimes.
  - Test if pre-signed upload URLs allow arbitrary file overwrites or extension alterations.

## 3. Phase 3: Container & Kubernetes Pod Security
- **Docker Socket & Engine APIs**:
  - Check for exposed daemon socket at `/var/run/docker.sock` inside compromised containers or TCP port 2375 on network edges.
  - Verification test: Query `GET http://127.0.0.1:2375/version` to prove unauthenticated root-level host control.
- **Kubernetes Pod Service Accounts**:
  - Check default token path: `/var/run/secrets/kubernetes.io/serviceaccount/token`.
  - Extract namespace: `cat /var/run/secrets/kubernetes.io/serviceaccount/namespace`.
  - Probe Kube-API Server: Test token privileges using `curl -k -H "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/v1/namespaces/default/pods`.
  - Check for overly permissive ClusterRoleBindings (e.g., service account having secret read or pod creation rights).
- **Container Escape Primitives**:
  - Check container capabilities: `capsh --print` (look for `CAP_SYS_ADMIN`, `CAP_SYS_PTRACE`, `CAP_NET_ADMIN`).
  - Check for privileged container execution: inspect `/dev/` for host disk devices (`/dev/sda1`).

## 4. Phase 4: Output Recording & Evidence Receipts
- Record all extracted cloud metadata, bucket listings, and service account tokens in `security_state`.
- Emit structured receipts:
  ```
  === CLOUD METADATA RECEIPT ===
  PROVIDER: <AWS / GCP / Azure>
  ROLE: <IAM Role / Service Account Name>
  CREDS DISCLOSED: <AccessKeyId / Token fingerprint>
  STORED: .morpheus/loot/credentials/<id>-cloud-creds.txt
  EVIDENCE: <verbatim metadata response excerpt>
  ```
- Re-evaluate objective: Once cloud credentials are acquired, test their scope against the engagement boundaries without testing out-of-scope accounts.
