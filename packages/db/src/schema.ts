import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Ownership model (§5.1):
 * - every tenant row carries workspace_id;
 * - candidate-owned rows carry candidate_id with a composite FK to their parent's (id, candidate_id) or
 *   (id, workspace_id), so the database itself rejects cross-candidate / cross-workspace references.
 */

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () => uuid('id').primaryKey().defaultRandom();
const ws = () => uuid('workspace_id').notNull();
const cand = () => uuid('candidate_id').notNull();
const created = () => ts('created_at').defaultNow().notNull();
const updated = () => ts('updated_at').defaultNow().notNull();

// ───────────────────────────── identity & access ─────────────────────────────

export const workspaces = pgTable('workspaces', {
  id: id(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
  settings: jsonb('settings').notNull().default({}),
  createdAt: created(),
});

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash'),
  createdAt: created(),
});

export const memberships = pgTable(
  'memberships',
  {
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'editor', 'viewer'] }).notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    expiresAt: ts('expires_at').notNull(),
    createdAt: created(),
    lastSeenAt: ts('last_seen_at').defaultNow().notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ───────────────────────────── candidates & profiles ─────────────────────────────

export const candidates = pgTable(
  'candidates',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    /** ContactFields — sensitive; never sent to providers without need. */
    contact: jsonb('contact').notNull().default({}),
    headline: text('headline'),
    locale: text('locale').notNull().default('en-GB'),
    preferences: jsonb('preferences').notNull().default({}),
    status: text('status', { enum: ['active', 'archived', 'pending_deletion'] })
      .notNull()
      .default('active'),
    isDemo: boolean('is_demo').notNull().default(false),
    revision: integer('revision').notNull().default(1),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    unique('candidates_id_ws_uq').on(t.id, t.workspaceId),
    index('candidates_ws_idx').on(t.workspaceId, t.status),
  ],
);

export const careerProfiles = pgTable(
  'career_profiles',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    title: text('title').notNull(),
    positioning: text('positioning').notNull().default(''),
    targetRoles: text('target_roles').array().notNull().default(sql`'{}'::text[]`),
    targetIndustries: text('target_industries').array().notNull().default(sql`'{}'::text[]`),
    targetRegions: text('target_regions').array().notNull().default(sql`'{}'::text[]`),
    emphasizedSkills: text('emphasized_skills').array().notNull().default(sql`'{}'::text[]`),
    hiddenClaimIds: uuid('hidden_claim_ids').array().notNull().default(sql`'{}'::uuid[]`),
    writingPreferences: jsonb('writing_preferences').notNull().default({}),
    isDefault: boolean('is_default').notNull().default(false),
    archived: boolean('archived').notNull().default(false),
    revision: integer('revision').notNull().default(1),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('career_profiles_id_cand_uq').on(t.id, t.candidateId),
    index('career_profiles_cand_idx').on(t.candidateId),
  ],
);

/**
 * The candidate's own structured profile (header extras, links, experience, education, skills, certifications,
 * projects, languages). One typed jsonb document per candidate with a revision for optimistic concurrency; the facts
 * in it are mirrored into evidence claims by the profile service (docs/adr/0010).
 */
export const candidateSelfProfiles = pgTable(
  'candidate_self_profiles',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    data: jsonb('data').notNull().default({}),
    revision: integer('revision').notNull().default(1),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('candidate_self_profiles_cand_uq').on(t.candidateId),
  ],
);

// ───────────────────────────── sources & evidence ─────────────────────────────

export const sources = pgTable(
  'sources',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    originalFilename: text('original_filename'),
    url: text('url'),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key'),
    mimeType: text('mime_type'),
    sizeBytes: integer('size_bytes'),
    status: text('status').notNull().default('uploaded'),
    parserVersion: text('parser_version'),
    provenance: jsonb('provenance').notNull().default({}),
    error: text('error'),
    fetchedAt: ts('fetched_at'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('sources_id_cand_uq').on(t.id, t.candidateId),
    uniqueIndex('sources_dedupe_uq').on(t.candidateId, t.sha256, t.parserVersion),
    index('sources_cand_idx').on(t.candidateId, t.status),
  ],
);

export const sourceSnapshots = pgTable(
  'source_snapshots',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    sourceId: uuid('source_id').notNull(),
    textHash: text('text_hash').notNull(),
    normalizedText: text('normalized_text').notNull(),
    meta: jsonb('meta').notNull().default({}),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.sourceId, t.candidateId],
      foreignColumns: [sources.id, sources.candidateId],
    }).onDelete('cascade'),
    unique('source_snapshots_id_cand_uq').on(t.id, t.candidateId),
  ],
);

export const sourceSpans = pgTable(
  'source_spans',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    snapshotId: uuid('snapshot_id').notNull(),
    startOffset: integer('start_offset').notNull(),
    endOffset: integer('end_offset').notNull(),
    page: integer('page'),
    path: text('path'),
    lineStart: integer('line_start'),
    lineEnd: integer('line_end'),
    commitSha: text('commit_sha'),
    textHash: text('text_hash').notNull(),
    excerpt: text('excerpt').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.snapshotId, t.candidateId],
      foreignColumns: [sourceSnapshots.id, sourceSnapshots.candidateId],
    }).onDelete('cascade'),
    unique('source_spans_id_cand_uq').on(t.id, t.candidateId),
    index('source_spans_snapshot_idx').on(t.snapshotId),
  ],
);

export const evidenceClaims = pgTable(
  'evidence_claims',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    /** Stable entity key grouping claims, e.g. "exp:harbourline" or "project:quarry". */
    entityKey: text('entity_key').notNull(),
    entityLabel: text('entity_label').notNull().default(''),
    predicate: text('predicate').notNull(),
    value: jsonb('value').notNull(),
    valueText: text('value_text').notNull(),
    assertionStatus: text('assertion_status').notNull().default('proposed'),
    verification: text('verification').notNull().default('unknown'),
    precision: text('precision'),
    confidenceHint: integer('confidence_hint'),
    supersededBy: uuid('superseded_by'),
    revision: integer('revision').notNull().default(1),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(entity_label,'') || ' ' || value_text)`,
    ),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('evidence_claims_id_cand_uq').on(t.id, t.candidateId),
    index('evidence_claims_cand_idx').on(t.candidateId, t.assertionStatus),
    index('evidence_claims_entity_idx').on(t.candidateId, t.entityKey),
    index('evidence_claims_search_idx').using('gin', t.search),
  ],
);

export const claimSupports = pgTable(
  'claim_supports',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    claimId: uuid('claim_id').notNull(),
    spanId: uuid('span_id'),
    relation: text('relation').notNull(),
    excerpt: text('excerpt').notNull().default(''),
    extractor: text('extractor').notNull(),
    extractorVersion: text('extractor_version').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.claimId, t.candidateId],
      foreignColumns: [evidenceClaims.id, evidenceClaims.candidateId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.spanId, t.candidateId],
      foreignColumns: [sourceSpans.id, sourceSpans.candidateId],
    }).onDelete('cascade'),
    index('claim_supports_claim_idx').on(t.claimId),
  ],
);

/** Reusable candidate facts / STAR stories / preferences (§6.4, §12.3). */
export const candidateAnswers = pgTable(
  'candidate_answers',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    kind: text('kind', { enum: ['story', 'preference', 'fact', 'motivation'] }).notNull(),
    prompt: text('prompt').notNull(),
    answer: text('answer').notNull(),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    scope: text('scope', { enum: ['candidate', 'profile', 'application'] })
      .notNull()
      .default('candidate'),
    scopeId: uuid('scope_id'),
    sensitive: boolean('sensitive').notNull().default(false),
    confirmedAt: ts('confirmed_at'),
    expiresAt: ts('expires_at'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    index('candidate_answers_cand_idx').on(t.candidateId),
  ],
);

// ───────────────────────────── jobs & applications ─────────────────────────────

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    canonicalUrl: text('canonical_url'),
    title: text('title').notNull().default(''),
    company: text('company').notNull().default(''),
    location: text('location'),
    currentSnapshotId: uuid('current_snapshot_id'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index('jobs_ws_idx').on(t.workspaceId), index('jobs_url_idx').on(t.workspaceId, t.canonicalUrl)],
);

export const jobSnapshots = pgTable(
  'job_snapshots',
  {
    id: id(),
    workspaceId: ws(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    inputKind: text('input_kind', { enum: ['url', 'paste', 'file', 'manual'] }).notNull(),
    sourceUrl: text('source_url'),
    pageTitle: text('page_title'),
    retrievalStatus: text('retrieval_status').notNull(),
    rawText: text('raw_text').notNull(),
    normalizedText: text('normalized_text').notNull(),
    textHash: text('text_hash').notNull(),
    extracted: jsonb('extracted').notNull().default({}),
    fetchedAt: ts('fetched_at').defaultNow().notNull(),
    createdAt: created(),
  },
  (t) => [index('job_snapshots_job_idx').on(t.jobId)],
);

export const companyResearch = pgTable('company_research', {
  id: id(),
  workspaceId: ws(),
  jobId: uuid('job_id')
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  pageTitle: text('page_title'),
  excerpt: text('excerpt').notNull(),
  sourceType: text('source_type', { enum: ['employer_stated', 'external_report', 'inference'] }).notNull(),
  fetchedAt: ts('fetched_at').notNull(),
  createdAt: created(),
});

export const requirements = pgTable(
  'requirements',
  {
    id: id(),
    workspaceId: ws(),
    jobSnapshotId: uuid('job_snapshot_id')
      .notNull()
      .references(() => jobSnapshots.id, { onDelete: 'cascade' }),
    phrase: text('phrase').notNull(),
    canonical: text('canonical').notNull(),
    aliases: text('aliases').array().notNull().default(sql`'{}'::text[]`),
    priority: text('priority').notNull(),
    type: text('type').notNull(),
    weight: integer('weight').notNull(),
    priorityEvidence: text('priority_evidence').notNull().default(''),
    spanStart: integer('span_start'),
    spanEnd: integer('span_end'),
    overrideReason: text('override_reason'),
    position: integer('position').notNull().default(0),
    createdAt: created(),
  },
  (t) => [index('requirements_snapshot_idx').on(t.jobSnapshotId)],
);

export const applications = pgTable(
  'applications',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'restrict' }),
    jobSnapshotId: uuid('job_snapshot_id'),
    primaryProfileId: uuid('primary_profile_id'),
    secondaryProfileIds: uuid('secondary_profile_ids').array().notNull().default(sql`'{}'::uuid[]`),
    status: text('status').notNull().default('saved'),
    notes: text('notes').notNull().default(''),
    dueDate: ts('due_date'),
    appliedAt: ts('applied_at'),
    revision: integer('revision').notNull().default(1),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.primaryProfileId, t.candidateId],
      foreignColumns: [careerProfiles.id, careerProfiles.candidateId],
    }),
    unique('applications_id_cand_uq').on(t.id, t.candidateId),
    index('applications_cand_idx').on(t.candidateId, t.status),
  ],
);

export const matches = pgTable(
  'matches',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    requirementId: uuid('requirement_id')
      .notNull()
      .references(() => requirements.id, { onDelete: 'cascade' }),
    grade: text('grade').notNull(),
    keywordState: text('keyword_state').notNull(),
    evidence: jsonb('evidence').notNull().default([]),
    rationale: text('rationale').notNull().default(''),
    suggestedAction: text('suggested_action').notNull().default(''),
    reviewStatus: text('review_status', { enum: ['proposed', 'accepted', 'corrected'] })
      .notNull()
      .default('proposed'),
    contextHash: text('context_hash').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    index('matches_app_idx').on(t.applicationId),
  ],
);

// ───────────────────────────── conversations ─────────────────────────────

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id'),
    title: text('title').notNull().default('New conversation'),
    archived: boolean('archived').notNull().default(false),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    unique('conversations_id_cand_uq').on(t.id, t.candidateId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    conversationId: uuid('conversation_id').notNull(),
    seq: integer('seq').notNull(),
    role: text('role', { enum: ['user', 'assistant', 'system', 'tool'] }).notNull(),
    content: jsonb('content').notNull(),
    citations: jsonb('citations').notNull().default([]),
    runId: uuid('run_id'),
    provider: text('provider'),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.conversationId, t.candidateId],
      foreignColumns: [conversations.id, conversations.candidateId],
    }).onDelete('cascade'),
    uniqueIndex('messages_conv_seq_uq').on(t.conversationId, t.seq),
  ],
);

// ───────────────────────────── documents ─────────────────────────────

export const documents = pgTable(
  'documents',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id'),
    kind: text('kind', { enum: ['resume', 'letter'] }).notNull(),
    title: text('title').notNull(),
    isMaster: boolean('is_master').notNull().default(false),
    status: text('status', { enum: ['draft', 'approved', 'archived'] })
      .notNull()
      .default('draft'),
    /** Working draft (autosave target). Immutable history lives in document_versions. */
    draft: jsonb('draft').notNull(),
    draftRevision: integer('draft_revision').notNull().default(1),
    draftHash: text('draft_hash').notNull(),
    currentVersionId: uuid('current_version_id'),
    approvedVersionId: uuid('approved_version_id'),
    /**
     * What a generated letter was based on (context hash, resume hash, claim ids, user-confirmed facts, ...).
     * Staleness is computed by comparing it with the live context (§12.3). Null for documents without such a basis.
     */
    basis: jsonb('basis'),
    /** Document this one was forked from (the candidate master for a tailored resume). Same candidate, checked by the service. */
    baseDocumentId: uuid('base_document_id'),
    /** Immutable snapshot of the base at fork time: the omission ledger compares against this, not the live base. */
    baseVersionId: uuid('base_version_id'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    unique('documents_id_cand_uq').on(t.id, t.candidateId),
    index('documents_cand_idx').on(t.candidateId, t.kind),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    documentId: uuid('document_id').notNull(),
    versionNumber: integer('version_number').notNull(),
    parentVersionId: uuid('parent_version_id'),
    reason: text('reason').notNull(),
    label: text('label'),
    content: jsonb('content').notNull(),
    contentHash: text('content_hash').notNull(),
    policyVersion: text('policy_version').notNull(),
    acceptedProposalIds: uuid('accepted_proposal_ids').array().notNull().default(sql`'{}'::uuid[]`),
    createdBy: uuid('created_by'),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.documentId, t.candidateId],
      foreignColumns: [documents.id, documents.candidateId],
    }).onDelete('cascade'),
    unique('document_versions_id_cand_uq').on(t.id, t.candidateId),
    uniqueIndex('document_versions_num_uq').on(t.documentId, t.versionNumber),
  ],
);

export const proposals = pgTable(
  'proposals',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    documentId: uuid('document_id').notNull(),
    baseRevision: integer('base_revision').notNull(),
    origin: text('origin').notNull(),
    summary: text('summary').notNull(),
    status: text('status').notNull().default('pending'),
    operations: jsonb('operations').notNull(),
    resolution: jsonb('resolution'),
    runId: uuid('run_id'),
    createdAt: created(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.documentId, t.candidateId],
      foreignColumns: [documents.id, documents.candidateId],
    }).onDelete('cascade'),
    index('proposals_doc_idx').on(t.documentId, t.status),
  ],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    documentId: uuid('document_id').notNull(),
    documentVersionId: uuid('document_version_id'),
    fileType: text('file_type', { enum: ['pdf', 'docx', 'md', 'txt', 'json'] }).notNull(),
    filename: text('filename').notNull(),
    checksum: text('checksum').notNull(),
    contentHash: text('content_hash').notNull(),
    rendererVersion: text('renderer_version').notNull(),
    renderConfig: jsonb('render_config').notNull().default({}),
    storageKey: text('storage_key').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    parserReport: jsonb('parser_report'),
    approval: text('approval', { enum: ['draft', 'final'] })
      .notNull()
      .default('draft'),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.documentId, t.candidateId],
      foreignColumns: [documents.id, documents.candidateId],
    }).onDelete('cascade'),
    index('artifacts_doc_idx').on(t.documentId),
  ],
);

// ───────────────────────────── questions & answers ─────────────────────────────

export const questions = pgTable(
  'questions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    originalText: text('original_text').notNull(),
    type: text('type').notNull(),
    required: boolean('required').notNull().default(false),
    options: jsonb('options'),
    limits: jsonb('limits'),
    sensitivity: text('sensitivity').notNull().default('normal'),
    position: integer('position').notNull().default(0),
    includeInPacket: boolean('include_in_packet').notNull().default(true),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    unique('questions_id_cand_uq').on(t.id, t.candidateId),
  ],
);

export const answerVersions = pgTable(
  'answer_versions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    questionId: uuid('question_id').notNull(),
    revision: integer('revision').notNull(),
    value: jsonb('value'),
    claimIds: uuid('claim_ids').array().notNull().default(sql`'{}'::uuid[]`),
    rationale: text('rationale').notNull().default(''),
    missingFacts: text('missing_facts').array().notNull().default(sql`'{}'::text[]`),
    status: text('status').notNull(),
    contextHash: text('context_hash').notNull(),
    origin: text('origin').notNull().default('user'),
    approvedAt: ts('approved_at'),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.questionId, t.candidateId],
      foreignColumns: [questions.id, questions.candidateId],
    }).onDelete('cascade'),
    uniqueIndex('answer_versions_rev_uq').on(t.questionId, t.revision),
  ],
);

/**
 * A built application packet (§12.3, A25): the exact approved artifacts zipped for the employer. The manifest (internal
 * ids, hashes, snapshot ids) lives here only and is never inside the ZIP.
 */
export const applicationPackets = pgTable(
  'application_packets',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    version: integer('version').notNull(),
    filename: text('filename').notNull(),
    storageKey: text('storage_key').notNull(),
    checksum: text('checksum').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    manifest: jsonb('manifest').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    uniqueIndex('application_packets_version_uq').on(t.applicationId, t.version),
  ],
);

/**
 * What was actually sent for an application, frozen when the user marks it as applied: the resume and the letter
 * as plain text (with the document version they came from) and the answers given. Never edited afterwards.
 */
export const applicationSubmissions = pgTable(
  'application_submissions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    submittedAt: ts('submitted_at').notNull(),
    snapshot: jsonb('snapshot').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    index('application_submissions_app_idx').on(t.applicationId, t.submittedAt),
  ],
);

/**
 * Interview log per application (ADR-0015): each interview as the candidate records it (type, format, date, people,
 * prep, notes, questions, strengths, things to improve, ratings, outcome). `details` holds the text and lists, checked
 * by `InterviewFields` in the domain package; the columns are what lists and counts sort and filter on.
 */
export const applicationInterviews = pgTable(
  'application_interviews',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    kind: text('kind').notNull(),
    format: text('format').notNull(),
    status: text('status').notNull(),
    outcome: text('outcome').notNull(),
    round: integer('round'),
    scheduledAt: ts('scheduled_at'),
    durationMinutes: integer('duration_minutes'),
    selfRating: integer('self_rating'),
    difficulty: integer('difficulty'),
    details: jsonb('details').notNull().default({}),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    index('application_interviews_app_idx').on(t.applicationId, t.scheduledAt),
    index('application_interviews_cand_idx').on(t.candidateId, t.scheduledAt),
  ],
);

/**
 * Career-tool drafts per application (SPEC §17): interview prep and follow-up/thank-you drafts. Drafts only; nothing
 * here is ever sent. `body` is the validated model output, `grounding` the deterministic grounding findings.
 */
export const applicationNotes = pgTable(
  'application_notes',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    kind: text('kind', { enum: ['interview_prep', 'follow_up'] }).notNull(),
    title: text('title').notNull(),
    status: text('status', { enum: ['draft', 'stale'] })
      .notNull()
      .default('draft'),
    body: jsonb('body').notNull(),
    grounding: jsonb('grounding').notNull().default([]),
    meta: jsonb('meta').notNull().default({}),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    index('application_notes_app_idx').on(t.applicationId, t.kind, t.createdAt),
  ],
);

// ───────────────────────────── skills & workflows ─────────────────────────────

export const skillPacks = pgTable(
  'skill_packs',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    origin: text('origin', { enum: ['builtin', 'imported', 'user'] }).notNull(),
    sourceUrl: text('source_url'),
    sourceRef: text('source_ref'),
    license: text('license'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: created(),
  },
  (t) => [uniqueIndex('skill_packs_slug_uq').on(t.workspaceId, t.slug)],
);

export const skills = pgTable(
  'skills',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    namespace: text('namespace').notNull(),
    slug: text('slug').notNull(),
    packId: uuid('pack_id').references(() => skillPacks.id, { onDelete: 'set null' }),
    origin: text('origin', { enum: ['builtin', 'imported', 'user'] }).notNull(),
    status: text('status', { enum: ['enabled', 'disabled', 'quarantined', 'archived'] }).notNull(),
    trust: text('trust', { enum: ['host', 'reviewed', 'unreviewed'] }).notNull(),
    currentVersionId: uuid('current_version_id'),
    forkedFromVersionId: uuid('forked_from_version_id'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex('skills_ns_slug_uq').on(t.workspaceId, t.namespace, t.slug)],
);

export const skillVersions = pgTable(
  'skill_versions',
  {
    id: id(),
    workspaceId: ws(),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    contentHash: text('content_hash').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    license: text('license'),
    frontmatter: jsonb('frontmatter').notNull(),
    instructions: text('instructions').notNull(),
    /** [{ path, sha256, size, kind: reference|script|asset|other, content? }] */
    files: jsonb('files').notNull().default([]),
    requestedTools: text('requested_tools').array().notNull().default(sql`'{}'::text[]`),
    grantedPermissions: text('granted_permissions').array().notNull().default(sql`'{}'::text[]`),
    sourceUrl: text('source_url'),
    sourceRef: text('source_ref'),
    auditFindings: jsonb('audit_findings').notNull().default([]),
    testResults: jsonb('test_results'),
    host: jsonb('host').notNull().default({}),
    createdAt: created(),
  },
  (t) => [uniqueIndex('skill_versions_num_uq').on(t.skillId, t.version)],
);

export const skillBindings = pgTable(
  'skill_bindings',
  {
    id: id(),
    workspaceId: ws(),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    scopeType: text('scope_type', {
      enum: ['workspace', 'candidate', 'profile', 'application', 'workflow'],
    }).notNull(),
    scopeId: uuid('scope_id'),
    mode: text('mode', { enum: ['include', 'available', 'exclude'] })
      .notNull()
      .default('include'),
    priority: integer('priority').notNull().default(0),
    pinnedVersionId: uuid('pinned_version_id'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: created(),
  },
  (t) => [index('skill_bindings_scope_idx').on(t.workspaceId, t.scopeType, t.scopeId)],
);

export const workflows = pgTable(
  'workflows',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    builtin: boolean('builtin').notNull().default(false),
    currentVersionId: uuid('current_version_id'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('workflows_slug_uq').on(t.workspaceId, t.slug)],
);

export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: id(),
    workspaceId: ws(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    nodes: jsonb('nodes').notNull(),
    policy: jsonb('policy').notNull().default({}),
    createdAt: created(),
  },
  (t) => [uniqueIndex('workflow_versions_num_uq').on(t.workflowId, t.version)],
);

// ───────────────────────────── runs ─────────────────────────────

export const runs = pgTable(
  'runs',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id'),
    workflowVersionId: uuid('workflow_version_id'),
    kind: text('kind').notNull(),
    state: text('state').notNull().default('queued'),
    contextSnapshot: jsonb('context_snapshot').notNull().default({}),
    input: jsonb('input').notNull().default({}),
    budget: jsonb('budget').notNull().default({}),
    usage: jsonb('usage').notNull().default({}),
    error: jsonb('error'),
    nextSeq: integer('next_seq').notNull().default(1),
    createdAt: created(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('runs_id_cand_uq').on(t.id, t.candidateId),
    index('runs_state_idx').on(t.workspaceId, t.state),
  ],
);

export const runSteps = pgTable(
  'run_steps',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    runId: uuid('run_id').notNull(),
    nodeId: text('node_id').notNull(),
    attempt: integer('attempt').notNull(),
    state: text('state').notNull(),
    inputHash: text('input_hash').notNull(),
    output: jsonb('output'),
    error: jsonb('error'),
    model: text('model'),
    skillVersionIds: uuid('skill_version_ids').array().notNull().default(sql`'{}'::uuid[]`),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    foreignKey({ columns: [t.runId, t.candidateId], foreignColumns: [runs.id, runs.candidateId] }).onDelete(
      'cascade',
    ),
    uniqueIndex('run_steps_attempt_uq').on(t.runId, t.nodeId, t.attempt),
  ],
);

export const runEvents = pgTable(
  'run_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: ws(),
    candidateId: cand(),
    runId: uuid('run_id').notNull(),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    stepId: text('step_id'),
    payload: jsonb('payload').notNull().default({}),
    at: ts('at').defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.runId, t.candidateId], foreignColumns: [runs.id, runs.candidateId] }).onDelete(
      'cascade',
    ),
    uniqueIndex('run_events_seq_uq').on(t.runId, t.seq),
  ],
);

export const evaluations = pgTable(
  'evaluations',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    documentId: uuid('document_id'),
    documentVersionId: uuid('document_version_id'),
    artifactId: uuid('artifact_id'),
    runId: uuid('run_id'),
    metric: text('metric').notNull(),
    metricVersion: text('metric_version').notNull(),
    subjectHash: text('subject_hash').notNull(),
    result: jsonb('result').notNull(),
    findings: jsonb('findings').notNull().default([]),
    blocking: boolean('blocking').notNull().default(false),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    index('evaluations_doc_idx').on(t.documentId, t.metric),
  ],
);

// ───────────────────────────── connections & credentials ─────────────────────────────

export const providerConfigs = pgTable('provider_configs', {
  id: id(),
  workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  providerType: text('provider_type').notNull(),
  baseUrl: text('base_url'),
  model: text('model').notNull(),
  settings: jsonb('settings').notNull().default({}),
  secretCiphertext: text('secret_ciphertext'),
  secretKeyId: text('secret_key_id'),
  secretHint: text('secret_hint'),
  enabled: boolean('enabled').notNull().default(true),
  isDefault: boolean('is_default').notNull().default(false),
  dataConsent: boolean('data_consent').notNull().default(false),
  lastTest: jsonb('last_test'),
  createdAt: created(),
  updatedAt: updated(),
});

export const mcpConnections = pgTable('mcp_connections', {
  id: id(),
  workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  transport: text('transport', { enum: ['streamable_http', 'stdio'] }).notNull(),
  url: text('url'),
  allowedTools: text('allowed_tools').array().notNull().default(sql`'{}'::text[]`),
  discoveredTools: jsonb('discovered_tools').notNull().default([]),
  secretCiphertext: text('secret_ciphertext'),
  secretKeyId: text('secret_key_id'),
  secretHint: text('secret_hint'),
  privateDataConsent: boolean('private_data_consent').notNull().default(false),
  enabled: boolean('enabled').notNull().default(false),
  lastTest: jsonb('last_test'),
  createdAt: created(),
});

/** Tokens for external agents calling our MCP server. Stored hashed. */
export const mcpTokens = pgTable('mcp_tokens', {
  id: id(),
  workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(),
  scopes: text('scopes').array().notNull(),
  candidateIds: uuid('candidate_ids').array().notNull().default(sql`'{}'::uuid[]`),
  /** Explicit "all candidates in this workspace, including ones created later" (the actor gets candidateScope = null). */
  allCandidates: boolean('all_candidates').notNull().default(false),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  lastUsedAt: ts('last_used_at'),
  createdAt: created(),
});

// ───────────────────────────── operations ─────────────────────────────

export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: ws(),
    actorType: text('actor_type', { enum: ['user', 'mcp_token', 'system', 'worker'] }).notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    result: text('result', { enum: ['ok', 'denied', 'error'] }).notNull(),
    meta: jsonb('meta').notNull().default({}),
    at: ts('at').defaultNow().notNull(),
  },
  (t) => [index('audit_ws_idx').on(t.workspaceId, t.at)],
);

/** PostgreSQL-backed durable task queue (SKIP LOCKED leases). See ADR-0004. */
export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    workspaceId: uuid('workspace_id'),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull().default({}),
    state: text('state', { enum: ['queued', 'running', 'done', 'failed', 'cancelled'] })
      .notNull()
      .default('queued'),
    idempotencyKey: text('idempotency_key').unique(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAt: ts('run_at').defaultNow().notNull(),
    lockedBy: text('locked_by'),
    lockedUntil: ts('locked_until'),
    lastError: text('last_error'),
    result: jsonb('result'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index('tasks_ready_idx').on(t.state, t.runAt)],
);

export const deletionJobs = pgTable('deletion_jobs', {
  id: id(),
  workspaceId: ws(),
  targetType: text('target_type').notNull(),
  targetId: uuid('target_id').notNull(),
  state: text('state').notNull().default('pending'),
  progress: jsonb('progress').notNull().default({}),
  error: text('error'),
  createdAt: created(),
  finishedAt: ts('finished_at'),
});

// ───────────────────────────── market radar ─────────────────────────────

/**
 * Market radar: a named set of job postings owned by one candidate (optionally scoped to one career lens).
 * Jobs in a radar set are NOT applications; an application is created explicitly from a job.
 */
export const radarSets = pgTable(
  'radar_sets',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    profileId: uuid('profile_id'),
    name: text('name').notNull(),
    revision: integer('revision').notNull().default(1),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.profileId, t.candidateId],
      foreignColumns: [careerProfiles.id, careerProfiles.candidateId],
    }),
    unique('radar_sets_id_cand_uq').on(t.id, t.candidateId),
    index('radar_sets_cand_idx').on(t.candidateId),
  ],
);

export const radarSetJobs = pgTable(
  'radar_set_jobs',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    setId: uuid('set_id').notNull(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    /** The immutable snapshot analysed (jobs can gain newer snapshots later). */
    jobSnapshotId: uuid('job_snapshot_id').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.setId, t.candidateId],
      foreignColumns: [radarSets.id, radarSets.candidateId],
    }).onDelete('cascade'),
    unique('radar_set_jobs_set_job_uq').on(t.setId, t.jobId),
    index('radar_set_jobs_set_idx').on(t.setId),
  ],
);

// ───────────────────────────── interview simulator ─────────────────────────────

/**
 * One practice interview for one application. `plan` holds the deterministic probe plan (targets with host-only claim
 * ids and skipped sensitive topics); `debrief` is filled when the session ends.
 */
export const interviewSessions = pgTable(
  'interview_sessions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    language: text('language', { enum: ['en', 'fr'] }).notNull(),
    focus: text('focus', { enum: ['mixed', 'weak_points', 'technical', 'behavioural'] })
      .notNull()
      .default('mixed'),
    plannedLength: integer('planned_length').notNull(),
    status: text('status', { enum: ['active', 'completed', 'abandoned'] })
      .notNull()
      .default('active'),
    plan: jsonb('plan').notNull(),
    debrief: jsonb('debrief'),
    provider: text('provider'),
    createdAt: created(),
    updatedAt: updated(),
    endedAt: ts('ended_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    unique('interview_sessions_id_cand_uq').on(t.id, t.candidateId),
    index('interview_sessions_app_idx').on(t.applicationId, t.createdAt),
  ],
);

export const interviewTurns = pgTable(
  'interview_turns',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    sessionId: uuid('session_id').notNull(),
    position: integer('position').notNull(),
    targetKey: text('target_key').notNull(),
    targetType: text('target_type').notNull(),
    targetLabel: text('target_label').notNull(),
    question: text('question').notNull(),
    answer: text('answer'),
    /** Host-validated evaluation (claim ids verified, STAR rewrite grounding-checked); null until answered. */
    evaluation: jsonb('evaluation'),
    createdAt: created(),
    answeredAt: ts('answered_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.sessionId, t.candidateId],
      foreignColumns: [interviewSessions.id, interviewSessions.candidateId],
    }).onDelete('cascade'),
    uniqueIndex('interview_turns_session_pos_uq').on(t.sessionId, t.position),
  ],
);

// ───────────────────────────── spoken career interview ─────────────────────────────

/**
 * A spoken career interview: the candidate talks, the app keeps audio (optional), a transcript and, once finalized,
 * one source whose spans are the transcript segments. Consent is explicit and stored with its timestamp.
 */
export const voiceSessions = pgTable(
  'voice_sessions',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    title: text('title').notNull(),
    language: text('language', { enum: ['en', 'fr'] }).notNull(),
    consentAt: ts('consent_at').notNull(),
    consentVersion: text('consent_version').notNull(),
    status: text('status', { enum: ['collecting', 'finalized'] })
      .notNull()
      .default('collecting'),
    /** The evidence source created at finalization. */
    sourceId: uuid('source_id'),
    /** Fact extraction state: { state, message?, proposed?, skipped?, dropped?, model? }. */
    extraction: jsonb('extraction').notNull().default({}),
    createdAt: created(),
    updatedAt: updated(),
    finalizedAt: ts('finalized_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.sourceId, t.candidateId],
      foreignColumns: [sources.id, sources.candidateId],
    }),
    unique('voice_sessions_id_cand_uq').on(t.id, t.candidateId),
    index('voice_sessions_cand_idx').on(t.candidateId, t.createdAt),
  ],
);

/** One recorded or uploaded audio part. The bytes live in object storage under `storage_key`. */
export const voiceAudio = pgTable(
  'voice_audio',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    sessionId: uuid('session_id').notNull(),
    /** Order of this part within the session timeline (audio parts and pasted text share one counter). */
    part: integer('part').notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    origin: text('origin', { enum: ['recording', 'upload'] }).notNull(),
    /** Start of this part on the session timeline, reported by the browser or derived from earlier parts. */
    offsetMs: integer('offset_ms').notNull().default(0),
    durationMs: integer('duration_ms'),
    status: text('status', { enum: ['queued', 'transcribing', 'transcribed', 'failed'] })
      .notNull()
      .default('queued'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.sessionId, t.candidateId],
      foreignColumns: [voiceSessions.id, voiceSessions.candidateId],
    }).onDelete('cascade'),
    unique('voice_audio_id_cand_uq').on(t.id, t.candidateId),
    index('voice_audio_session_idx').on(t.sessionId, t.part),
  ],
);

/** A timestamped transcript segment. At finalization each one gets a source span (`span_id`). */
export const voiceSegments = pgTable(
  'voice_segments',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    sessionId: uuid('session_id').notNull(),
    audioId: uuid('audio_id'),
    part: integer('part').notNull(),
    idx: integer('idx').notNull(),
    startMs: integer('start_ms'),
    endMs: integer('end_ms'),
    text: text('text').notNull(),
    origin: text('origin', { enum: ['transcriber', 'manual'] }).notNull(),
    edited: boolean('edited').notNull().default(false),
    spanId: uuid('span_id'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.sessionId, t.candidateId],
      foreignColumns: [voiceSessions.id, voiceSessions.candidateId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.audioId, t.candidateId],
      foreignColumns: [voiceAudio.id, voiceAudio.candidateId],
    }),
    foreignKey({
      columns: [t.spanId, t.candidateId],
      foreignColumns: [sourceSpans.id, sourceSpans.candidateId],
    }),
    index('voice_segments_session_idx').on(t.sessionId, t.part, t.idx),
  ],
);

// ───────────────────────────── external-agent model tasks ─────────────────────────────

/**
 * One model call routed to an external agent (Claude Code, Codex) instead of a provider API (ADR-0011). The host
 * assembles the system prompt, prompt and output schema exactly as for a provider; the agent reads the task over MCP
 * and submits an output, which the host validates and then replays into the originating operation, so every existing
 * guard applies unchanged. `candidate_id` is null only for workspace-level work (skill builder/evaluation).
 */
export const modelTasks = pgTable(
  'model_tasks',
  {
    id: id(),
    workspaceId: ws().references(() => workspaces.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id'),
    /** Snapshot of the actor that started the operation (never a secret): resumes run as this actor. */
    actor: jsonb('actor').notNull(),
    taskClass: text('task_class').notNull(),
    /** Feature label (`advisor`, `letter`, `run`...) and a human-readable purpose. */
    feature: text('feature').notNull(),
    purpose: text('purpose').notNull(),
    contractId: text('contract_id'),
    /** Stable key of the originating operation plus the positional index of this call inside it. */
    operationKey: text('operation_key').notNull(),
    callIndex: integer('call_index').notNull(),
    requestHash: text('request_hash').notNull(),
    system: text('system').notNull(),
    prompt: text('prompt').notNull(),
    /** Image inputs (base64) for vision tasks such as a screenshot of application questions. */
    images: jsonb('images'),
    outputMode: text('output_mode', { enum: ['text', 'json'] }).notNull(),
    outputSchema: jsonb('output_schema'),
    status: text('status', { enum: ['pending', 'submitted', 'consumed', 'expired', 'cancelled'] })
      .notNull()
      .default('pending'),
    output: jsonb('output'),
    validationErrors: jsonb('validation_errors'),
    attempts: integer('attempts').notNull().default(0),
    /** `{kind:'run', runId, nodeId, attempt}` or `{kind:'operation', name, args}` (what to resume on submit). */
    origin: jsonb('origin').notNull(),
    /** Set when the prompt changed between the pause and the replay (context drift); the output is still used. */
    drift: jsonb('drift'),
    /** Final outcome of the originating operation (ok, or the error code and message the user should see). */
    outcome: jsonb('outcome'),
    submittedBy: text('submitted_by'),
    settledAt: ts('settled_at'),
    submittedAt: ts('submitted_at'),
    consumedAt: ts('consumed_at'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    index('model_tasks_ws_status_idx').on(t.workspaceId, t.status),
    index('model_tasks_op_idx').on(t.workspaceId, t.operationKey),
    uniqueIndex('model_tasks_open_call_uq')
      .on(t.workspaceId, t.operationKey, t.callIndex)
      .where(sql`settled_at is null and status in ('pending', 'submitted', 'consumed')`),
  ],
);

// ───────────────────────────── wave 2: context documents, proof projects, hiring committee ─────────────────────────────

/**
 * A learning or context document the candidate added on the Profile page (course page, certificate, talk, article,
 * pasted text). Its text is one `sources` row (kind `context_document`); the skills it names become PROPOSED claims
 * the candidate confirms in one place. `state` is the extraction state only: "N facts to review" and "done" are
 * derived from the claims.
 */
export const profileDocuments = pgTable(
  'profile_documents',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    title: text('title').notNull(),
    origin: text('origin', { enum: ['file', 'url', 'text'] }).notNull(),
    learningType: text('learning_type', {
      enum: ['course', 'certificate', 'talk', 'article', 'portfolio', 'other'],
    })
      .notNull()
      .default('other'),
    url: text('url'),
    filename: text('filename'),
    sourceId: uuid('source_id').notNull(),
    /** The candidate's own words ("I completed this course on ..."), stored once as a candidate-attested claim. */
    statement: text('statement'),
    completedOn: text('completed_on'),
    statementClaimId: uuid('statement_claim_id'),
    state: text('state', { enum: ['extracting', 'awaiting_agent', 'extracted', 'failed'] })
      .notNull()
      .default('extracting'),
    /** Last extraction result: proposed, linked, dropped, model, message. */
    extraction: jsonb('extraction').notNull().default({}),
    /** Re-matching summary after the candidate confirmed facts from this document. */
    impact: jsonb('impact'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.sourceId, t.candidateId],
      foreignColumns: [sources.id, sources.candidateId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.statementClaimId, t.candidateId],
      foreignColumns: [evidenceClaims.id, evidenceClaims.candidateId],
    }),
    unique('profile_documents_id_cand_uq').on(t.id, t.candidateId),
    uniqueIndex('profile_documents_source_uq').on(t.sourceId),
    index('profile_documents_cand_idx').on(t.candidateId, t.createdAt),
  ],
);

/**
 * A weekend mini-project plan that would give the candidate real evidence for a skill they lack. One per candidate and
 * skill. It never credits the skill: that needs a linked repository with commits and the candidate's confirmation.
 */
export const proofProjects = pgTable(
  'proof_projects',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    skillKey: text('skill_key').notNull(),
    skillLabel: text('skill_label').notNull(),
    /** Where the gap was found: { applicationId, requirementId, phrase, jobTitle, company }. */
    origin: jsonb('origin').notNull().default({}),
    plan: jsonb('plan').notNull(),
    planVersion: text('plan_version').notNull(),
    revision: integer('revision').notNull().default(1),
    status: text('status', { enum: ['planned', 'repo_linked', 'evidenced', 'dropped'] })
      .notNull()
      .default('planned'),
    repoUrl: text('repo_url'),
    repoSourceId: uuid('repo_source_id'),
    repoLinkedAt: ts('repo_linked_at'),
    model: text('model'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.repoSourceId, t.candidateId],
      foreignColumns: [sources.id, sources.candidateId],
    }),
    uniqueIndex('proof_projects_cand_skill_uq').on(t.candidateId, t.skillKey),
    index('proof_projects_cand_idx').on(t.candidateId, t.updatedAt),
  ],
);

/**
 * One pass of the simulated hiring committee over one application's packet (three reviewers and a synthesis, at most
 * four model calls). Advice only: nothing in a pass edits a document.
 */
export const committeePasses = pgTable(
  'committee_passes',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    applicationId: uuid('application_id').notNull(),
    status: text('status', { enum: ['running', 'completed', 'failed'] })
      .notNull()
      .default('running'),
    /** What was read: content hash, document ids and revisions, counts. Never the packet text itself. */
    packet: jsonb('packet').notNull().default({}),
    verdicts: jsonb('verdicts'),
    synthesis: jsonb('synthesis'),
    callsPlanned: integer('calls_planned').notNull().default(4),
    model: text('model'),
    error: text('error'),
    createdAt: created(),
    updatedAt: updated(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.applicationId, t.candidateId],
      foreignColumns: [applications.id, applications.candidateId],
    }).onDelete('cascade'),
    index('committee_passes_app_idx').on(t.applicationId, t.createdAt),
  ],
);

// ───────────────────────────── Tremplin link ─────────────────────────────

/**
 * Link between one candidate and that person's own Tremplin account (a local learning/career app exposing an MCP
 * server). One account is one person, so the link is per candidate. The bearer token is sealed like provider keys and
 * never returned; imported learning records only ever become PROPOSED claims.
 */
export const tremplinLinks = pgTable(
  'tremplin_links',
  {
    id: id(),
    workspaceId: ws(),
    candidateId: cand(),
    url: text('url').notNull().default('http://host.docker.internal:8000/mcp'),
    /** Host header override for the local-only Tremplin (it refuses any non-local Host). */
    hostHeader: text('host_header').default('127.0.0.1:8000'),
    /** Base address of the Tremplin web UI, used only to build "open in Tremplin" links. */
    appUrl: text('app_url').notNull().default('http://127.0.0.1:5173'),
    secretCiphertext: text('secret_ciphertext'),
    secretKeyId: text('secret_key_id'),
    tokenMask: text('token_mask'),
    lastSyncAt: ts('last_sync_at'),
    lastSync: jsonb('last_sync'),
    lastError: text('last_error'),
    /** applicationId -> Tremplin posting id, so a re-run does not create the posting twice. */
    postings: jsonb('postings').notNull().default({}),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    foreignKey({
      columns: [t.candidateId, t.workspaceId],
      foreignColumns: [candidates.id, candidates.workspaceId],
    }).onDelete('cascade'),
    unique('tremplin_links_candidate_uq').on(t.candidateId),
  ],
);
