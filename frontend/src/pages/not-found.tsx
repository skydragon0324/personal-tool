import Link from "@/components/link";
import { t } from "@/i18n";

export default function NotFoundPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-xl font-semibold">404</h1>
      <p>{t("common.pageNotFound")}</p>
      <Link href="/today" className="underline">
        {t("common.goHome")}
      </Link>
    </main>
  );
}
