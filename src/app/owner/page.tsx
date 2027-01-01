import type { Metadata } from "next";
import Link from "next/link";
import { hasOwnerSession } from "@/lib/owner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { signInOwner, signOutOwner } from "./actions";
import { requestLanguage } from "@/lib/request-language";
import { messages } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeSwitcher } from "@/components/theme-switcher";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: `${messages[await requestLanguage()].ownerAccess} · Bazeni Zagreb`,
    robots: { index: false, follow: false },
  };
}

export default async function OwnerPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const [owner, { error, next }, language] = await Promise.all([
    hasOwnerSession(),
    searchParams,
    requestLanguage(),
  ]);
  const t = messages[language];
  const configured = !!process.env.POOLS_API_SECRET;
  return (
    <main className="owner-page">
      <div className="owner-navigation">
        <Link href="/agenda" prefetch={false}>
          ← {t.backToSchedule}
        </Link>
        <div className="header-actions">
          <ThemeSwitcher />
          <LanguageSwitcher />
        </div>
      </div>
      <h1>{t.ownerAccess}</h1>
      {owner ? (
        <>
          <p>{t.ownerEnabled}</p>
          <p>
            <Link href="/owner/jobs">
              {language === "hr"
                ? "Poslovi i AI potrošnja"
                : "Job runs & AI usage"}{" "}
              →
            </Link>
          </p>
          <p>
            <Link href="/owner/jobs#changes">
              {language === "hr" ? "Promjene rasporeda" : "Schedule changes"} →
            </Link>
          </p>
          <form action={signOutOwner}>
            <Button type="submit">{t.signOut}</Button>
          </form>
        </>
      ) : configured ? (
        <>
          <p>{t.ownerIntro}</p>
          <form action={signInOwner}>
            {next === "/owner/jobs" ? (
              <input type="hidden" name="next" value="/owner/jobs" />
            ) : null}
            <FieldGroup>
              <Field data-invalid={error === "invalid" || undefined}>
                <FieldLabel htmlFor="owner-key">{t.ownerKey}</FieldLabel>
                <Input
                  id="owner-key"
                  name="key"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={4096}
                  aria-invalid={error === "invalid" || undefined}
                  aria-describedby={
                    error === "invalid" ? "owner-error" : undefined
                  }
                />
                {error === "invalid" && (
                  <FieldError id="owner-error">{t.invalidKey}</FieldError>
                )}
              </Field>
              <Field>
                <Button type="submit">{t.enableRefresh}</Button>
              </Field>
            </FieldGroup>
          </form>
        </>
      ) : (
        <p>{t.ownerUnconfigured}</p>
      )}
    </main>
  );
}
