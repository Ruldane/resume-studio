import { describe, expect, it } from 'vitest';
import { type MatchClaim, matchRequirement } from './matching';

const claim = (over: Partial<MatchClaim> & Pick<MatchClaim, 'id' | 'valueText'>): MatchClaim => ({
  predicate: 'used_skill',
  entityLabel: 'Synthetic Corp — Backend Engineer',
  assertionStatus: 'confirmed',
  verification: 'candidate_attested',
  entityKind: 'employment',
  ...over,
});

// Synthetic candidate for acceptance A05.
const python = claim({ id: 'c-python', valueText: 'Built FastAPI services in Python' });
const ragProject = claim({
  id: 'c-rag',
  predicate: 'worked_on_project',
  valueText: 'Built a retrieval-augmented generation assistant over PDF manuals',
  entityLabel: 'DocChat (personal project)',
  entityKind: 'personal_project',
});
const docker = claim({ id: 'c-docker', valueText: 'Containerized services with Docker' });
const candidate = [python, ragProject, docker];

describe('matchRequirement — acceptance A05', () => {
  it('grades Python as direct with exact keyword evidence', () => {
    const r = matchRequirement({ phrase: 'Python', canonical: 'Python' }, candidate);
    expect(r.grade).toBe('direct');
    expect(r.keywordState).toBe('exact');
    expect(r.evidence.map((e) => e.claimId)).toEqual(['c-python']);
  });

  it('grades RAG from a personal project as direct-or-partial with a personal-project caveat', () => {
    const r = matchRequirement({ phrase: 'RAG', canonical: 'Retrieval-augmented generation' }, candidate);
    expect(['direct', 'partial']).toContain(r.grade);
    expect(r.keywordState).toBe('alias');
    expect(r.rationale).toMatch(/personal project/i);
    expect(r.evidence[0]!.claimId).toBe('c-rag');
  });

  it('treats a production RAG requirement as partial and asks about deployment', () => {
    const r = matchRequirement(
      {
        phrase: 'Production RAG experience',
        canonical: 'Retrieval-augmented generation',
        type: 'experience',
      },
      candidate,
    );
    expect(r.grade).toBe('partial');
    expect(r.suggestedQuestion).toMatch(/production/i);
  });

  it('never claims Kubernetes from Docker: semantic, not direct', () => {
    const r = matchRequirement({ phrase: 'Kubernetes', canonical: 'Kubernetes' }, candidate);
    expect(r.grade).not.toBe('direct');
    expect(['partial', 'unknown']).toContain(r.grade);
    expect(r.keywordState).toBe('semantic');
    expect(r.evidence).toEqual([
      { claimId: 'c-docker', why: expect.stringMatching(/related.*not equivalent/i) },
    ]);
    expect(r.rationale).toMatch(/does not establish Kubernetes/i);
    expect(r.suggestedQuestion).toMatch(/Kubernetes/);
    expect(r.suggestedAction).not.toBe('include');
  });
});

describe('matchRequirement — evidence rules', () => {
  it('returns unknown (not missing) when nothing matches', () => {
    const r = matchRequirement({ phrase: 'Rust', canonical: 'Rust' }, candidate);
    expect(r.grade).toBe('unknown');
    expect(r.keywordState).toBe('absent');
    expect(r.suggestedQuestion).toMatch(/Rust/);
  });

  it('returns missing only when the candidate confirmed absence', () => {
    const r = matchRequirement({ phrase: 'Rust', canonical: 'Rust' }, candidate, { confirmedAbsent: true });
    expect(r.grade).toBe('missing');
    expect(r.suggestedAction).toBe('acknowledge_gap');
  });

  it('downgrades repository-observed evidence to partial with an authorship question', () => {
    const repo = claim({
      id: 'c-repo',
      valueText: 'Repository uses pgvector and Kubernetes manifests',
      verification: 'repository_observed',
      entityKind: 'repository',
    });
    const r = matchRequirement({ phrase: 'Kubernetes', canonical: 'Kubernetes' }, [repo]);
    expect(r.grade).toBe('partial');
    expect(r.suggestedQuestion).toMatch(/author|contribut/i);
  });

  it('does not use proposed or inferred claims as direct evidence', () => {
    const proposed = claim({ id: 'c-p', valueText: 'Python scripting', assertionStatus: 'proposed' });
    const inferred = claim({ id: 'c-i', valueText: 'Python', verification: 'inferred' });
    const r = matchRequirement({ phrase: 'Python', canonical: 'Python' }, [proposed, inferred]);
    expect(r.grade).toBe('unknown');
    expect(r.keywordState).toBe('exact');
    expect(r.suggestedAction).toBe('ask_candidate');
  });

  it('ignores rejected and superseded claims entirely', () => {
    const rejected = claim({ id: 'c-x', valueText: 'Python', assertionStatus: 'rejected' });
    const r = matchRequirement({ phrase: 'Python', canonical: 'Python' }, [rejected]);
    expect(r.grade).toBe('unknown');
    expect(r.keywordState).toBe('absent');
    expect(r.evidence).toEqual([]);
  });

  it('reports conflicting when a disputed claim matches', () => {
    const disputed = claim({ id: 'c-d', valueText: 'Python', assertionStatus: 'disputed' });
    const r = matchRequirement({ phrase: 'Python', canonical: 'Python' }, [python, disputed]);
    expect(r.grade).toBe('conflicting');
    expect(r.suggestedAction).toBe('resolve_conflict');
  });

  it('grades a more specific skill as transferable for a broader requirement', () => {
    const pg = claim({ id: 'c-pg', valueText: 'Tuned PostgreSQL queries' });
    const r = matchRequirement({ phrase: 'relational databases', canonical: 'Relational databases' }, [pg]);
    expect(r.grade).toBe('transferable');
    expect(r.keywordState).toBe('semantic');
  });

  it('does not treat Java as evidence for Python', () => {
    const java = claim({ id: 'c-j', valueText: 'Java microservices' });
    const r = matchRequirement({ phrase: 'Python', canonical: 'Python' }, [java]);
    expect(r.grade).toBe('unknown');
    expect(r.evidence).toEqual([]);
  });

  it('marks a years requirement partial because duration is not established by keyword evidence', () => {
    const r = matchRequirement(
      { phrase: '5+ years of Python', canonical: 'Python', type: 'experience', yearsRequired: 5 },
      candidate,
    );
    expect(r.grade).toBe('partial');
    expect(r.rationale).toMatch(/5 years/);
  });

  it('matches free-text requirements outside the taxonomy by exact wording', () => {
    const c = claim({ id: 'c-pay', valueText: 'Owned payment reconciliation for 3 markets' });
    const r = matchRequirement({ phrase: 'payment reconciliation', canonical: 'payment reconciliation' }, [
      c,
    ]);
    expect(r.grade).toBe('direct');
  });
});
