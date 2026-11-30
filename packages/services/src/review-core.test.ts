import { applyOperations, blockHash } from '@resume-studio/documents';
import type { ResumeDocument } from '@resume-studio/domain';
import { buildDemoResume } from '@resume-studio/test-fixtures';
import { describe, expect, it } from 'vitest';
import { computeLedger, documentClaimRefs, lintEnglish, unreferencedFactBlocks } from './review-core';

const C = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function docWith(texts: string[], locale: ResumeDocument['locale']): ResumeDocument {
  const d = buildDemoResume();
  d.locale = locale;
  d.headline = null;
  d.summary = [];
  d.sections = [
    {
      id: 'sec-a',
      kind: 'experience',
      label: 'Experience',
      order: 0,
      locked: false,
      hidden: false,
      entries: [
        {
          id: 'ent-a',
          kind: 'experience',
          title: 'Engineer',
          description: [],
          bullets: texts.map((text, i) => ({
            id: `b-${i}`,
            kind: 'bullet' as const,
            text,
            claimIds: [],
            requirementIds: [],
            locked: false,
          })),
          items: [],
          claimIds: [],
          locked: false,
        },
      ],
    },
  ];
  return d;
}

const codes = (d: ResumeDocument) => lintEnglish(d, d.locale).map((f) => f.code);

describe('english lint', () => {
  it('flags US spelling in en-GB and GB spelling in en-US, but not valid words such as analysis', () => {
    const gb = lintEnglish(
      docWith(['Improved the colour handling and behavior of the analysis tool.'], 'en-GB'),
      'en-GB',
    );
    const spell = gb.filter((f) => f.code === 'locale_spelling');
    expect(spell).toHaveLength(1);
    expect(spell[0]?.message).toMatch(/behavior/);
    expect(spell[0]?.blockId).toBe('b-0');
    const us = lintEnglish(docWith(['Improved the colour handling of the analysis tool.'], 'en-US'), 'en-US');
    expect(us.filter((f) => f.code === 'locale_spelling')).toHaveLength(1);
    // -ize is accepted Oxford spelling in en-GB: reported as information, not a warning.
    const oxford = lintEnglish(docWith(['Optimized the pipeline.'], 'en-GB'), 'en-GB');
    expect(oxford.find((f) => f.code === 'locale_spelling')?.severity).toBe('info');
  });

  it('en-CA accepts either variant but not a mixture', () => {
    expect(codes(docWith(['Improved the color scheme.'], 'en-CA'))).not.toContain('locale_spelling');
    expect(
      codes(docWith(['Improved the color scheme.', 'Fixed the behaviour of the centre widget.'], 'en-CA')),
    ).toContain('locale_spelling');
  });

  it('flags first person in bullets, repeated words and generic filler', () => {
    const f = lintEnglish(
      docWith(
        [
          'I built the service for my team.',
          'Built the the parser.',
          'Results-driven team player who shipped APIs.',
        ],
        'en-GB',
      ),
      'en-GB',
    );
    expect(f.map((x) => x.code)).toEqual(
      expect.arrayContaining(['first_person_in_bullet', 'repeated_word', 'generic_filler']),
    );
    expect(f.every((x) => x.message.length > 0 && !/score|probability/i.test(x.message))).toBe(true);
  });

  it('does not flag a clean document', () => {
    expect(codes(docWith(['Built a Go service handling shipment events.'], 'en-GB'))).toEqual([]);
  });
});

describe('factual structure helpers', () => {
  it('finds blocks that state numbers or titles without claim refs, and lists every claim ref', () => {
    const d = docWith(['Cut latency by 40%.', 'Mentored engineers.'], 'en-GB');
    d.sections[0]!.entries[0]!.bullets[1]!.claimIds = [C(2)];
    d.sections[0]!.entries[0]!.claimIds = [C(3)];
    expect(unreferencedFactBlocks(d).map((b) => b.block.id)).toEqual(['b-0']);
    expect(
      documentClaimRefs(d)
        .map((r) => r.claimId)
        .sort(),
    ).toEqual([C(2), C(3)]);
  });
});

describe('omission ledger from document claim refs', () => {
  const base = docWith(
    ['Built a Go tracking service.', 'Mentored two engineers.', 'Ran the on-call rota.'],
    'en-GB',
  );
  base.sections[0]!.entries[0]!.bullets.forEach((b, i) => {
    b.claimIds = [C(i + 1)];
  });

  it('reports retained, rephrased, omitted-with-justification and added claims', () => {
    const ops = [
      {
        op: 'removeBlock' as const,
        blockId: 'b-2',
        oldHash: blockHash({ text: 'Ran the on-call rota.' }),
        rationale: 'Not relevant to the role.',
        claimIds: [C(3)],
        requirementIds: [],
        risk: 'medium' as const,
      },
      {
        op: 'replaceText' as const,
        blockId: 'b-1',
        oldHash: blockHash({ text: 'Mentored two engineers.' }),
        text: 'Mentored two engineers on code review.',
        rationale: 'r',
        claimIds: [C(2)],
        requirementIds: [],
        risk: 'low' as const,
      },
      {
        op: 'insertBlock' as const,
        container: {
          area: 'entry' as const,
          sectionId: 'sec-a',
          entryId: 'ent-a',
          field: 'bullets' as const,
        },
        afterBlockId: 'b-1',
        block: {
          id: 'b-new',
          kind: 'bullet' as const,
          text: 'Added a new supported detail.',
          claimIds: [C(9)],
          requirementIds: [],
          locked: false,
        },
        rationale: 'r',
        claimIds: [C(9)],
        requirementIds: [],
        risk: 'low' as const,
      },
    ];
    const applied = applyOperations(base, ops);
    expect(applied.rejected).toEqual([]);
    const ledger = computeLedger(base, applied.doc, {
      criticalClaimIds: [C(1)],
      justifications: { [C(3)]: 'Not relevant to the role.' },
    });
    const status = Object.fromEntries(ledger.entries.map((e) => [e.claimId, e.status]));
    expect(status).toEqual({
      [C(1)]: 'retained',
      [C(2)]: 'rephrased',
      [C(3)]: 'omitted_justified',
      [C(9)]: 'added',
    });
    expect(ledger.blockers).toEqual([]);
  });

  it('an omitted critical claim is a blocker even with a justification', () => {
    const applied = applyOperations(base, [
      {
        op: 'removeBlock',
        blockId: 'b-0',
        oldHash: blockHash({ text: 'Built a Go tracking service.' }),
        rationale: 'Shorter.',
        claimIds: [C(1)],
        requirementIds: [],
        risk: 'medium',
      },
    ]);
    const ledger = computeLedger(base, applied.doc, {
      criticalClaimIds: [C(1)],
      justifications: { [C(1)]: 'Shorter.' },
    });
    expect(ledger.blockers.map((b) => b.code)).toEqual(['critical_support_removed']);
  });
});
