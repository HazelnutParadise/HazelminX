import { LinkButton } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { ListFoot } from "../lists/ListFoot";
import { readWholeList } from "../lists/api";
import type { Plan } from "../projects/api";
import { approvalKeys, AWAITING, planHref } from "./paths";
import { When } from "../projects/parts";
import { LoadFailure, PageSkeleton, StaleNote, StateBlock } from "../shell/PageStates";

/**
 * 活動 › 待批准 (ticket 016.2): the change plans waiting for an approval. Core lists only plans whose every
 * target this account may see, and a plan past its time limit is no longer "awaiting", so neither appears.
 */
export function ApprovalsList() {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: approvalKeys.awaiting,
    queryFn: ({ signal }) =>
      readWholeList<Plan>(`/management/v1/change-plans?state=${AWAITING}&sort=expiresAt`, signal),
    refetchInterval: 15_000,
  });
  if (list.isError && !list.data) {
    return (
      <div className="hx-panel-body">
        <LoadFailure
          title={t("approvals.listFailed")}
          error={list.error}
          impact={t("approvals.listFailedImpact")}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      </div>
    );
  }
  if (!list.data) {
    return (
      <div className="hx-panel-body">
        <PageSkeleton delayMs={400} />
      </div>
    );
  }
  const rows = list.data.items;
  return (
    <>
      {list.isError && (
        <div className="hx-panel-body">
          <StaleNote
            readAt={list.dataUpdatedAt}
            error={list.error}
            onRetry={() => void list.refetch()}
            retrying={list.isFetching}
          />
        </div>
      )}
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock
            title={t("approvals.empty.title")}
            detail={<p className="hx-note">{t("approvals.empty.detail")}</p>}
          />
        </div>
      ) : (
        <>
          <div className="hx-table-wrap">
            <Table className="hx-table hx-cards-sm hx-approvals">
              <Table.Header>
                <Table.Row>
                  <Table.Head>{t("approvals.col.what")}</Table.Head>
                  <Table.Head>{t("approvals.col.risk")}</Table.Head>
                  <Table.Head>{t("approvals.col.by")}</Table.Head>
                  <Table.Head>{t("approvals.col.expires")}</Table.Head>
                  <Table.Head>
                    <span className="hx-visually-hidden">{t("approvals.open")}</span>
                  </Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((pl) => {
                  const href = planHref(pl);
                  const high = pl.risk === "high";
                  return (
                    <Table.Row key={pl.id}>
                      <Table.Cell>
                        <UntrustedName className="hx-name" value={pl.summary ?? ""} />
                      </Table.Cell>
                      <Table.Cell data-label={t("approvals.col.risk")}>
                        <StatusLabel tone={high ? "danger" : "info"}>
                          {t(high ? "approvals.risk.high" : "approvals.risk.normal")}
                        </StatusLabel>
                        {pl.approval?.ownerRequired && <div className="hx-sub">{t("approvals.ownerOnly")}</div>}
                      </Table.Cell>
                      <Table.Cell data-label={t("approvals.col.by")}>
                        <UntrustedName value={pl.requestedBy?.name || pl.requestedBy?.id || "—"} />
                      </Table.Cell>
                      <Table.Cell className="hx-nowrap" data-label={t("approvals.col.expires")}>
                        <When iso={pl.expiresAt} />
                      </Table.Cell>
                      <Table.Cell className="hx-acts">
                        {href ? (
                          <LinkButton
                            href={href}
                            variant="secondary"
                            aria-label={t("approvals.openOf", { what: pl.summary ?? "" })}
                          >
                            {t("approvals.open")}
                          </LinkButton>
                        ) : (
                          <span className="hx-muted">{t("approvals.noScreen")}</span>
                        )}
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table>
          </div>
          <ListFoot shown={rows.length} page={list.data.page} />
        </>
      )}
    </>
  );
}
