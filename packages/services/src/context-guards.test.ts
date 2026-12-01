/**
 * Pure host rules for facts read out of a learning document: quotes must be in the document, the label must be in the quote,
 * credentials only from certificates, sensitive topics skipped, wording composed by the host.
 */
import { LEARNING_EXTRACT_CONTRACT, LearningExtractOutput } from '@resume-studio/ai';
import { describe, expect, it } from 'vitest';
import { gateLearningFacts, learningExtraction, locateQuote, spanAround } from './context-guards';

const TEXT = `Cloud Native Fundamentals
Module 1: Containers and images
Module 2: Deploying workloads on Kubernetes
Module 3: Observability with Prometheus
Certificate of completion: Cloud Native Practitioner
`;

const out = (facts: Array<Record<string, unknown>>) =>
  LearningExtractOutput.parse({ facts: facts.map((f) => ({ confidence: 60, ...f })) });

describe('learning extraction contract', () => {
  it('has a valid example, an invalid example and the untrusted-data rule', () => {
    const c = LEARNING_EXTRACT_CONTRACT;
    expect(c.outputSchema.safeParse(c.examples.valid).success).toBe(true);
    expect(c.outputSchema.safeParse(c.examples.invalid).success).toBe(false);
    expect(c.instructions).toMatch(/untrusted/i);
    expect(c.instructions).toMatch(/never infer/i);
  });
});

describe('quote location', () => {
  it('finds exact, case-insensitive and whitespace-different quotes, and refuses absent ones', () => {
    expect(locateQuote(TEXT, 'Deploying workloads on Kubernetes')).not.toBeNull();
    expect(locateQuote(TEXT, 'deploying   WORKLOADS on kubernetes')).not.toBeNull();
    expect(locateQuote(TEXT, 'Infrastructure with Terraform')).toBeNull();
    expect(locateQuote(TEXT, 'ab')).toBeNull();
  });

  it('expands a quote to its line', () => {
    const at = locateQuote(TEXT, 'Kubernetes')!;
    const span = spanAround(TEXT, at.start, at.end);
    expect(TEXT.slice(span.start, span.end)).toBe('Module 2: Deploying workloads on Kubernetes');
    expect(span.lineStart).toBe(3);
  });
});

describe('learning fact gate', () => {
  const ctx = { title: 'Cloud Native Fundamentals', learningType: 'course' as const };

  it('keeps supported skills with host-composed wording and drops everything else with a reason', () => {
    const r = gateLearningFacts(
      out([
        { kind: 'skill', label: 'Kubernetes', quote: 'Deploying workloads on Kubernetes' },
        { kind: 'skill', label: 'Prometheus', quote: 'Observability with Prometheus' },
        { kind: 'skill', label: 'Terraform', quote: 'Infrastructure with Terraform' }, // not in the document
        { kind: 'skill', label: 'Docker', quote: 'Containers and images' }, // quote does not name it
        { kind: 'certification', label: 'Cloud Native Practitioner', quote: 'Cloud Native Practitioner' }, // not a certificate
        { kind: 'skill', label: 'sick leave planning', quote: 'Module 1: Containers and images' }, // sensitive
        { kind: 'skill', label: 'Kubernetes', quote: 'Deploying workloads on Kubernetes' }, // duplicate
      ]),
      TEXT,
      ctx,
    );
    expect(r.kept.map((k) => k.entityLabel)).toEqual(['Kubernetes', 'Prometheus']);
    expect(r.dropped.map((d) => d.reason).sort()).toEqual([
      'certificate_not_allowed',
      'duplicate',
      'label_not_in_quote',
      'quote_not_found',
    ]);
    expect(r.skippedSensitive).toBe(1);
    // Wording is the host's: a course never turns into workplace experience.
    expect(r.kept[0]!.valueText).toBe(
      'Kubernetes: covered in the course "Cloud Native Fundamentals" (learning, not workplace experience)',
    );
    expect(r.kept[0]!.entityKey).toBe('skill:kubernetes');
  });

  it('accepts a credential only from a document marked as a certificate', () => {
    const r = gateLearningFacts(
      out([
        { kind: 'certification', label: 'Cloud Native Practitioner', quote: 'Cloud Native Practitioner' },
      ]),
      TEXT,
      { title: 'Certificate', learningType: 'certificate' },
    );
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]!.predicate).toBe('holds_certification');
    expect(r.kept[0]!.valueText).toContain('Certificate: Cloud Native Practitioner');
  });

  it('builds one span per fact, anchored to the document text, as an ai extraction', () => {
    const r = gateLearningFacts(
      out([{ kind: 'skill', label: 'Kubernetes', quote: 'Deploying workloads on Kubernetes' }]),
      TEXT,
      ctx,
    );
    const ex = learningExtraction(r.kept, TEXT, ctx);
    expect(ex.method).toBe('ai');
    expect(ex.claims).toHaveLength(1);
    expect(ex.claims[0]!.verification).toBe('document_supported');
    const span = ex.spans[ex.claims[0]!.span]!;
    expect(TEXT.slice(span.start, span.end)).toContain('Kubernetes');
  });
});
