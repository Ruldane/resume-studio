import { describe, expect, it } from 'vitest';
import { clusterKeywords, detectTerms, findTermOccurrences, keywordKey, normalizeKeyword } from './keywords';
import {
  areEquivalent,
  canonicalize,
  lookupTerm,
  relationBetween,
  TAXONOMY,
  TAXONOMY_VERSION,
} from './taxonomy';

describe('normalizeKeyword / keywordKey', () => {
  it('folds case, unicode compatibility forms and diacritics', () => {
    expect(normalizeKeyword('  Ｐｙｔｈｏｎ  ')).toBe('python');
    expect(normalizeKeyword('Résumé  Parsing')).toBe('resume parsing');
  });
  it('treats hyphens, slashes and underscores as separators in keys but keeps tech punctuation', () => {
    expect(keywordKey('Retrieval-Augmented Generation')).toBe(keywordKey('retrieval augmented generation'));
    expect(keywordKey('CI/CD')).toBe('ci cd');
    expect(keywordKey('C++')).toBe('c++');
    expect(keywordKey('C#')).toBe('c#');
    expect(keywordKey('.NET')).toBe('.net');
    expect(keywordKey('Node.js.')).toBe('node.js');
  });
});

describe('taxonomy', () => {
  it('ships a curated starter taxonomy of at least 150 terms with a version', () => {
    expect(TAXONOMY.length).toBeGreaterThanOrEqual(150);
    expect(TAXONOMY_VERSION).toMatch(/^taxonomy-/);
    const ids = new Set(TAXONOMY.map((t) => t.id));
    expect(ids.size).toBe(TAXONOMY.length);
  });
  it('has no alias shared by two different terms', () => {
    const seen = new Map<string, string>();
    for (const t of TAXONOMY) {
      for (const form of [t.canonical, ...t.aliases]) {
        const key = keywordKey(form);
        const prior = seen.get(key);
        expect(prior === undefined || prior === t.id, `${form} in ${t.id} and ${prior}`).toBe(true);
        seen.set(key, t.id);
      }
    }
  });
  it('resolves acronyms and aliases to the same cluster', () => {
    const pairs: [string, string][] = [
      ['RAG', 'retrieval-augmented generation'],
      ['k8s', 'Kubernetes'],
      ['JS', 'JavaScript'],
      ['Postgres', 'PostgreSQL'],
      ['CI/CD', 'continuous integration'],
      ['LLMs', 'large language models'],
      ['NLP', 'natural language processing'],
      ['ML', 'machine learning'],
      ['AWS', 'Amazon Web Services'],
    ];
    for (const [a, b] of pairs) {
      expect(areEquivalent(a, b), `${a} ~ ${b}`).toBe(true);
    }
  });
  it('keeps related concepts distinct from aliases', () => {
    expect(areEquivalent('Docker', 'Kubernetes')).toBe(false);
    expect(relationBetween('Kubernetes', 'Docker')).toBe('related');
    expect(areEquivalent('Python', 'Java')).toBe(false);
    expect(relationBetween('Python', 'Java')).toBe('none');
    expect(areEquivalent('JavaScript', 'TypeScript')).toBe(false);
  });
  it('reports hierarchy direction of the second term relative to the first', () => {
    expect(relationBetween('Python', 'FastAPI')).toBe('narrower');
    expect(relationBetween('FastAPI', 'Python')).toBe('broader');
    expect(relationBetween('relational databases', 'Postgres')).toBe('narrower');
  });
  it('canonicalizes phrases and reports how they matched', () => {
    expect(canonicalize('k8s')).toEqual({
      canonical: 'Kubernetes',
      termId: 'kubernetes',
      matchedVia: 'alias',
    });
    expect(canonicalize('Kubernetes')).toMatchObject({ matchedVia: 'canonical' });
    expect(canonicalize('Underwater basket weaving')).toEqual({
      canonical: 'Underwater basket weaving',
      termId: null,
      matchedVia: 'none',
    });
    expect(lookupTerm('nope')).toBeNull();
  });
});

describe('findTermOccurrences', () => {
  it('finds exact occurrences with source offsets', () => {
    const text = 'Built a RAG pipeline in Python.';
    const hits = findTermOccurrences(text, 'Python');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ state: 'exact', matched: 'Python' });
    expect(text.slice(hits[0]!.start, hits[0]!.end)).toBe('Python');
  });
  it('reports alias occurrences separately from exact ones', () => {
    const text = 'Retrieval-augmented generation with pgvector; also RAG evaluation.';
    const hits = findTermOccurrences(text, 'RAG');
    expect(hits.map((h) => h.state)).toEqual(['alias', 'exact']);
    expect(hits[0]!.matched).toBe('Retrieval-augmented generation');
  });
  it('respects word boundaries and does not match inside other words', () => {
    expect(findTermOccurrences('JavaScript developer', 'Java')).toEqual([]);
    expect(findTermOccurrences('Using C++ daily', 'C')).toEqual([]);
    expect(findTermOccurrences('We go to market fast', 'Go')).toEqual([]);
    expect(findTermOccurrences('Services written in Go and Golang', 'Go')).toHaveLength(2);
  });
  it('keeps correct offsets across accented and wide characters', () => {
    const text = 'Équipe café — Kubernetes (k8s) 🚀 Python';
    const hits = findTermOccurrences(text, 'Kubernetes');
    expect(hits.map((h) => text.slice(h.start, h.end))).toEqual(['Kubernetes', 'k8s']);
    const py = findTermOccurrences(text, 'python');
    expect(text.slice(py[0]!.start, py[0]!.end)).toBe('Python');
  });
  it('matches free phrases not in the taxonomy as exact text', () => {
    const hits = findTermOccurrences(
      'Experience with payment reconciliation flows',
      'Payment Reconciliation',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.state).toBe('exact');
  });
});

describe('detectTerms', () => {
  it('detects multiword terms using the longest non-overlapping match', () => {
    const found = detectTerms(
      'Shipped retrieval augmented generation on Amazon Web Services with Kubernetes',
    );
    expect(found.map((f) => f.termId)).toEqual(['rag', 'aws', 'kubernetes']);
  });
  it('does not detect Kubernetes from Docker', () => {
    expect(detectTerms('Docker and docker-compose').map((f) => f.termId)).toEqual(['docker', 'docker']);
  });
});

describe('clusterKeywords', () => {
  it('deduplicates alias clusters so repetition is not multiple requirements', () => {
    const clusters = clusterKeywords([
      'RAG',
      'retrieval-augmented generation',
      'Kubernetes',
      'k8s',
      'K8S',
      'Docker',
    ]);
    expect(clusters.map((c) => c.clusterId)).toEqual(['rag', 'kubernetes', 'docker']);
    expect(clusters[1]).toMatchObject({ canonical: 'Kubernetes', count: 3 });
    expect(clusters[1]!.phrases).toEqual(['Kubernetes', 'k8s', 'K8S']);
  });
  it('clusters unknown phrases by normalized key', () => {
    const clusters = clusterKeywords(['Payment reconciliation', 'payment  reconciliation']);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.termId).toBeNull();
    expect(clusters[0]!.clusterId).toBe('custom:payment reconciliation');
  });
});
