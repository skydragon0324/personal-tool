import { Button, Loader, Modal, Select, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";

import { t } from "@/i18n";
import { notifyApiError } from "@/lib/notify";

import { useDocMutations, useDocPeople } from "../hooks/use-docs";
import type { DocAccess, DocRole, DocSummary, ShareRole } from "../types";

function roleLabel(role: DocRole): string {
  switch (role) {
    case "view":
      return t("docs.roleView");
    case "comment":
      return t("docs.roleComment");
    case "edit":
      return t("docs.roleEdit");
    case "manage":
      return t("docs.roleManage");
  }
}

const roleOptions = () =>
  (["view", "comment", "edit"] as const).map((role) => ({ value: role, label: roleLabel(role) }));

/** Who can open a document. People who manage it can change this; others can only look. */
export function ShareModal({
  doc,
  opened,
  onClose,
}: {
  doc: DocSummary;
  opened: boolean;
  onClose: () => void;
}) {
  const peopleQuery = useDocPeople(doc.id, opened);
  const { setBoardRole, share, removeShare } = useDocMutations();
  const [loginId, setLoginId] = useState("");
  const [role, setRole] = useState<ShareRole>("view");
  const canManage = doc.role === "manage";
  const busy = setBoardRole.isPending || share.isPending || removeShare.isPending;
  const data = peopleQuery.data;

  const onError = (error: unknown) => notifyApiError(error, t("docs.couldNotShare"));

  function add() {
    const trimmed = loginId.trim();
    if (!trimmed) return;
    share.mutate(
      { docId: doc.id, loginId: trimmed, role },
      { onSuccess: () => setLoginId(""), onError },
    );
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("docs.shareTitle", { title: doc.title })}
      radius="lg"
      size="lg"
    >
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          {t("docs.shareBody")}
        </Text>
        {canManage ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <TextInput
              label={t("docs.shareWith")}
              placeholder={t("members.loginIdPlaceholder")}
              value={loginId}
              onChange={(event) => setLoginId(event.currentTarget.value)}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 basis-48"
            />
            <Select
              aria-label={t("docs.access")}
              data={roleOptions()}
              value={role}
              onChange={(value) => value && setRole(value as ShareRole)}
              allowDeselect={false}
              className="w-40"
            />
            <Button type="submit" loading={share.isPending} disabled={!loginId.trim()}>
              {t("board.share")}
            </Button>
          </form>
        ) : null}

        {peopleQuery.isLoading ? <Loader size="sm" /> : null}
        {peopleQuery.isError ? (
          <div role="alert">
            <Text size="sm">{t("docs.couldNotLoadPeople")}</Text>
            <Button size="xs" variant="light" mt="xs" onClick={() => void peopleQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : null}
        {data ? (
          <>
            <Select
              label={t("docs.boardAccess")}
              description={t("docs.boardAccessHint")}
              data={roleOptions()}
              value={data.board_role}
              onChange={(value) =>
                value &&
                setBoardRole.mutate(
                  { docId: doc.id, role: value as ShareRole },
                  { onError },
                )
              }
              allowDeselect={false}
              disabled={!canManage || busy}
            />
            <ul className="m-0 list-none divide-y divide-[var(--app-border)] p-0">
              {data.people.map((person) => (
                <li
                  key={person.user_id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <p className="m-0 truncate text-sm font-medium">{person.display_name}</p>
                    <p className="m-0 truncate text-xs text-[var(--app-text-muted)]">
                      {person.login_id}
                      {" · "}
                      {describe(person)}
                    </p>
                  </div>
                  {canManage && person.role !== "manage" ? (
                    <div className="flex items-center gap-1">
                      <Select
                        size="xs"
                        aria-label={t("docs.accessFor", { name: person.display_name })}
                        data={roleOptions()}
                        value={person.role}
                        onChange={(value) =>
                          value &&
                          share.mutate(
                            { docId: doc.id, loginId: person.login_id, role: value as ShareRole },
                            { onError },
                          )
                        }
                        allowDeselect={false}
                        disabled={busy}
                        className="w-32"
                      />
                      {person.has_share ? (
                        <Button
                          size="xs"
                          variant="subtle"
                          color={person.on_board ? "gray" : "red"}
                          disabled={busy}
                          onClick={() =>
                            removeShare.mutate(
                              { docId: doc.id, userId: person.user_id },
                              { onError },
                            )
                          }
                        >
                          {person.on_board ? t("docs.useBoardAccess") : t("docs.removeAccess")}
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-sm text-[var(--app-text-muted)]">
                      {roleLabel(person.role)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Stack>
    </Modal>
  );
}

function describe(person: DocAccess): string {
  if (!person.on_board) return t("docs.personOutside");
  return person.has_share ? t("docs.personOwnAccess") : t("docs.personOnBoard");
}
