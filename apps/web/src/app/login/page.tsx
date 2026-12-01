import { UserPlus } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServices } from '@/server/services';
import { getSessionActor } from '@/server/session';
import { BrandMark, Wordmark } from '@/ui/brand';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  if (await getSessionActor()) redirect('/desk');
  const s = await getServices();
  const needsSetup = await s.auth.needsSetup();

  return (
    <main className="min-h-dvh grid lg:grid-cols-[minmax(0,1.15fr)_minmax(380px,0.85fr)]">
      <section className="relative flex flex-col justify-between px-6 py-8 sm:px-12 lg:px-16 lg:py-12 border-b lg:border-b-0 lg:border-r hairline">
        <div className="flex items-center gap-2.5 text-ink">
          <BrandMark size={26} />
          <Wordmark />
        </div>

        <div className="my-14 lg:my-0 max-w-[640px] rise">
          <p className="eyebrow mb-5">The evidence-led application workbench</p>
          <h1 className="page-title">
            Every line on your resume, <em className="font-normal text-accent">accounted for.</em>
          </h1>
          <p className="mt-6 text-[17px] text-muted max-w-[52ch]">
            Build a source-linked record of your career once. For each role, read the posting, find the
            evidence that answers it, and write a resume, letter and answers you can stand behind — without
            inventing a single claim.
          </p>

          <ol className="thread mt-10 space-y-4 max-w-[520px]" aria-label="How a claim is traced">
            <li className="thread-node" data-active="true">
              <span className="stamp stamp-copper mr-2">Must</span>
              <span className="text-sm">“Experience building retrieval-augmented generation systems”</span>
            </li>
            <li className="thread-node">
              <span className="stamp stamp-accent mr-2">Evidence</span>
              <span className="text-sm">Resume · Harbourline · document Q&amp;A service on pgvector</span>
            </li>
            <li className="thread-node">
              <span className="stamp stamp-muted mr-2">Draft</span>
              <span className="text-sm">“Designed and built a document question-answering service…”</span>
            </li>
          </ol>
        </div>

        <p className="text-xs text-muted max-w-[60ch]">
          Drafts are proposals until you approve them. Resume Studio never submits applications and never
          guarantees an ATS result or an interview.
        </p>
      </section>

      <section className="flex items-center justify-center px-6 py-10 sm:px-12">
        <div className="w-full max-w-[380px]">
          <LoginForm needsSetup={needsSetup} demoEnabled={s.env.demoMode} />
          {needsSetup ? (
            <p className="mt-6 text-sm text-muted">
              First time here?{' '}
              <Link href="/setup" className="text-accent font-semibold underline underline-offset-4">
                Create the private workspace owner
              </Link>
              .
            </p>
          ) : (
            <>
              {s.auth.signupOpen() && (
                <Link href="/register" className="btn btn-outline w-full mt-4">
                  <UserPlus size={16} aria-hidden />
                  Create an account
                </Link>
              )}
              <details className="mt-6 text-sm text-muted">
                <summary className="cursor-pointer font-semibold text-ink">Forgot your password?</summary>
                <p className="mt-2">
                  Passwords are reset on the machine that runs Resume Studio — no e-mail is sent. In the
                  project folder, run:
                </p>
                <pre className="mt-2 overflow-x-auto rounded-md border hairline bg-surface-2 p-3 text-xs text-ink">
                  docker compose exec web pnpm --filter @resume-studio/services reset-password -- --email
                  you@example.com
                </pre>
                <p className="mt-2">
                  It prints a temporary password once. Sign in with it, then change it in Settings → Account.
                </p>
              </details>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
