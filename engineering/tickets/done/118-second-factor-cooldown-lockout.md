# 118 — 有密碼的攻擊者不能靠持續送錯的第二驗證碼把帳號擁有者擋在外面

**Epic:** 身分與存取（`epic:iam`）
**User Story:** 帳號擁有者在被攻擊時仍然可以用第二驗證登入
**Milestone:** M3 網站入口與安全防護
**Blocked by:** 065 管理員可以為每個入口設定可信代理模式，Cloudflare Tunnel 流量取得正確訪客 IP
**規格章節:** 無（來自 2026-11-11 之前記在 AGENTS.md 的後續事項）
**Issue:** [#136](https://github.com/HazelnutParadise/hazelminx/issues/136)

## What it delivers

第二步的失敗計數（`#2fa:`）目前按帳號計、不分來源，持有密碼的攻擊者可以讓第二步一直處於冷卻，與 IAM-012 衝突。使用者已決定票 014 先合併、另外修。候選改法有兩個：接上可信代理後改成「帳號＋來源」計數，再加較高的帳號總上限；或讓 Passkey 成功不受這個計數影響。動工時先選定做法並寫成決策紀錄。

## Acceptance criteria

- [x] 選定的做法寫進 `/engineering/decisions/`。 — [決策 0041](../../decisions/0041-second-factor-limits-per-source-with-account-caps.md)。
- [x] 攻擊者從一個來源持續送錯的第二驗證碼時，帳號擁有者從另一個來源仍然可以完成第二步登入。 — `iam` 的 `TestWrongCodesFromOneSourceDoNotLockTheOwnerOutElsewhere`（拿掉修正後會失敗，已實測）；`api` 的 `TestSecondFactorCoolDownIgnoresForgedForwardingHeaders`。
- [x] 單一來源的猜測次數仍然受冷卻限制，帳號總嘗試數有上限。 — `TestOneSourceGetsOnlyAFewGuessesBeforeItWaits`、`TestCodeGuessesAcrossSourcesAreCappedPerAccount`、`TestRecoveryCodeGuessesAcrossSourcesAreCappedToo`、`TestGuessBudgetHoldsUnderABurst`（500 個同時送出只檢查 30 個）。
- [x] 來源位址只採用可信代理送來的值（票 065）。 — 目前沒有設定任何可信代理，所以只採用連線實際的位址；`TestSecondFactorCoolDownIgnoresForgedForwardingHeaders` 證明偽造的 `X-Forwarded-For`、`X-Real-IP` 不會讓每次猜測看起來像新位址。可信代理的設定畫面與 Cloudflare Tunnel 仍在票 065。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

- 2026-11-29 完成。票上寫 Blocked by 065，但 Core 的 `IAMOptions.TrustedProxies` 早就存在而且預設不信任任何代理，來源位址已經是連線實際的位址，所以不用等 065。065 做出來後，經可信代理進來的訪客會自動套用同一套計數。
- 檢查時抓到並修掉：改成依來源計數後，復原碼的猜測失去了帳號層級的限制（換位址就能再猜）。加了復原碼自己的總上限。
- 取捨寫在決策 0041「後果」：攻擊進行中，擁有者從沒用過的位址、只用驗證碼會登不進來，要改用平常的位址、Passkey 或復原碼。
