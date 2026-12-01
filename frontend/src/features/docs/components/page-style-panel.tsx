import { Button, SegmentedControl, Stack, Text } from "@mantine/core";

import { t } from "@/i18n";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { useDocMutations } from "../hooks/use-docs";
import type { DocPage, PageFont, PageStyle, PageTextSize, PageWidth } from "../types";
import { saveBefore } from "./doc-actions";

/** The page's font, text size and width. Only this page changes, unless it is applied to all. */
export function PageStylePanel({
  page,
  pageIds,
}: {
  page: DocPage;
  /** Every page of the document. */
  pageIds: string[];
}) {
  const { updatePageSettings, applyTypography } = useDocMutations();
  const font = page.style.font ?? "sans";
  const size = page.style.size ?? "normal";
  const width = page.style.width ?? "default";

  const save = (style: PageStyle) =>
    updatePageSettings.mutate(
      { pageId: page.id, style },
      { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
    );

  async function applyToAll() {
    if (!window.confirm(t("docs.applyToAllConfirm", { count: pageIds.length }))) return;
    if (!(await saveBefore(pageIds))) return;
    applyTypography.mutate(
      { docId: page.doc_id, font, size },
      {
        onSuccess: () => notifySuccess(t("docs.appliedToAll")),
        onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")),
      },
    );
  }

  return (
    <Stack gap="xs">
      <Text size="sm" fw={600} id="doc-style-font">
        {t("editor.font")}
      </Text>
      <SegmentedControl
        aria-labelledby="doc-style-font"
        size="xs"
        fullWidth
        value={font}
        onChange={(value) => save({ font: value as PageFont })}
        data={[
          { value: "sans", label: t("docs.fontSans") },
          { value: "serif", label: t("docs.fontSerif") },
          { value: "mono", label: t("docs.fontMono") },
        ]}
      />
      <Text size="sm" fw={600} id="doc-style-size">
        {t("docs.textSize")}
      </Text>
      <SegmentedControl
        aria-labelledby="doc-style-size"
        size="xs"
        fullWidth
        value={size}
        onChange={(value) => save({ size: value as PageTextSize })}
        data={[
          { value: "small", label: t("docs.sizeSmall") },
          { value: "normal", label: t("docs.sizeNormal") },
          { value: "large", label: t("docs.sizeLarge") },
        ]}
      />
      <Text size="sm" fw={600} id="doc-style-width">
        {t("docs.pageWidth")}
      </Text>
      <SegmentedControl
        aria-labelledby="doc-style-width"
        size="xs"
        fullWidth
        value={width}
        onChange={(value) => save({ width: value as PageWidth })}
        data={[
          { value: "default", label: t("docs.widthDefault") },
          { value: "full", label: t("docs.widthFull") },
        ]}
      />
      {pageIds.length > 1 ? (
        <Button
          size="xs"
          variant="light"
          mt={4}
          loading={applyTypography.isPending || updatePageSettings.isPending}
          onClick={() => void applyToAll()}
        >
          {t("docs.applyToAll")}
        </Button>
      ) : null}
    </Stack>
  );
}
