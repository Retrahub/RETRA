/*
 * What went wrong with a wallet request, in one word, so Swap and Pools can say it in plain language:
 *   "rejected" the visitor said no; "open" another request is still waiting in the wallet; "slow" sent, but not confirmed
 *   in time; "gas" not enough ETH for the network fee; "wallet" the wallet or its connection broke; null = something else.
 */
export function walletProblem(e) {
  const codes = [];
  let text = "";
  for (let x = e, n = 0; x && n < 8; x = x.cause, n++) {
    codes.push(x.code, x.name);
    text += ` ${x.shortMessage || ""} ${x.message || ""} ${x.details || ""}`;
  }
  if (codes.includes(4001) || codes.includes("UserRejectedRequestError") || /user (rejected|denied)/i.test(text)) return "rejected";
  if (codes.includes(-32002) || /already (pending|processing)/i.test(text)) return "open";
  if (codes.includes("WaitForTransactionReceiptTimeoutError")) return "slow";
  if (/insufficient funds|exceeds the balance of the account/i.test(text)) return "gas";
  if (codes.includes(4900) || codes.includes(4901) || /disconnected/i.test(text)) return "wallet";
  return null;
}
