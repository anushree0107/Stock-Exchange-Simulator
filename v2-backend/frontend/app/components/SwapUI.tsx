"use client";
import { useState } from "react";
import { placeOrder } from "../utils/httpClient";

export function SwapUI({ market }: { market: string }) {
  const [price, setPrice] = useState("1000");
  const [quantity, setQuantity] = useState("1");
  const [userId, setUserId] = useState("1");
  const [activeTab, setActiveTab] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<"limit" | "market">("limit");
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [baseAsset, quoteAsset] = market.split("_");
  const orderTotal =
    Number.isFinite(Number(price)) && Number.isFinite(Number(quantity))
      ? (Number(price) * Number(quantity)).toFixed(2)
      : "0.00";

  async function handleSubmit() {
    setStatusMessage(null);
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`;
      const result = await placeOrder({
        market,
        price: price.trim(),
        quantity: quantity.trim(),
        side: activeTab,
        userId: userId.trim(),
        idempotencyKey,
      });
      setStatusMessage(
        `Order ${result.orderId.slice(0, 8)} placed (filled: ${result.executedQty})`
      );
    } catch (err: any) {
      const msg =
        err?.response?.data?.error?.message ||
        err?.message ||
        "Failed to place order";
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <div className="flex flex-col">
        <div className="flex flex-row h-[60px]">
          <BuyButton activeTab={activeTab} setActiveTab={setActiveTab} />
          <SellButton activeTab={activeTab} setActiveTab={setActiveTab} />
        </div>
        <div className="flex flex-col gap-1">
          <div className="px-3">
            <div className="flex flex-row flex-0 gap-5">
              <LimitButton type={type} setType={setType} />
              <MarketButton type={type} setType={setType} />
            </div>
          </div>
          <div className="flex flex-col px-3 gap-3">
            <div className="flex flex-col gap-1">
              <p className="text-xs font-normal text-baseTextMedEmphasis">
                User ID
              </p>
              <input
                className="h-9 rounded-lg border border-baseBorderLight bg-[var(--background)] px-3 text-sm"
                type="text"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                placeholder="1"
              />
            </div>

            <div className="flex flex-col gap-2">
              <p className="text-xs font-normal text-baseTextMedEmphasis">
                Price ({quoteAsset || "INR"})
              </p>
              <div className="flex flex-col relative">
                <input
                  step="0.01"
                  placeholder="0"
                  className="h-12 rounded-lg border-2 border-solid border-baseBorderLight bg-[var(--background)] px-3 text-right text-2xl leading-9"
                  type="text"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <p className="text-xs font-normal text-baseTextMedEmphasis">
                Quantity ({baseAsset || "TATA"})
              </p>
              <div className="flex flex-col relative">
                <input
                  step="0.01"
                  placeholder="0"
                  className="h-12 rounded-lg border-2 border-solid border-baseBorderLight bg-[var(--background)] px-3 text-right text-2xl leading-9"
                  type="text"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </div>
              <div className="flex justify-end flex-row">
                <p className="font-medium pr-2 text-xs text-baseTextMedEmphasis">
                  ≈ {orderTotal} {quoteAsset || "INR"}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className={`font-semibold text-center h-12 rounded-xl text-base px-4 py-2 my-2 disabled:opacity-50 ${
                activeTab === "buy"
                  ? "bg-greenPrimaryButtonBackground text-greenPrimaryButtonText"
                  : "bg-red-600 text-white"
              }`}
            >
              {submitting
                ? "Submitting..."
                : activeTab === "buy"
                  ? `Buy ${baseAsset || ""}`
                  : `Sell ${baseAsset || ""}`}
            </button>

            {statusMessage && (
              <p className="text-xs text-green-400">{statusMessage}</p>
            )}
            {errorMessage && (
              <p className="text-xs text-red-400">{errorMessage}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function LimitButton({
  type,
  setType,
}: {
  type: "limit" | "market";
  setType: (t: "limit" | "market") => void;
}) {
  return (
    <div
      className="flex flex-col cursor-pointer justify-center py-2"
      onClick={() => setType("limit")}
    >
      <div
        className={`text-sm font-medium py-1 border-b-2 ${
          type === "limit"
            ? "border-accentBlue text-baseTextHighEmphasis"
            : "border-transparent text-baseTextMedEmphasis hover:border-baseTextHighEmphasis hover:text-baseTextHighEmphasis"
        }`}
      >
        Limit
      </div>
    </div>
  );
}

function MarketButton({
  type,
  setType,
}: {
  type: "limit" | "market";
  setType: (t: "limit" | "market") => void;
}) {
  return (
    <div
      className="flex flex-col cursor-pointer justify-center py-2"
      onClick={() => setType("market")}
    >
      <div
        className={`text-sm font-medium py-1 border-b-2 ${
          type === "market"
            ? "border-accentBlue text-baseTextHighEmphasis"
            : "border-transparent text-baseTextMedEmphasis hover:border-baseTextHighEmphasis hover:text-baseTextHighEmphasis"
        }`}
      >
        Market
      </div>
    </div>
  );
}

function BuyButton({
  activeTab,
  setActiveTab,
}: {
  activeTab: "buy" | "sell";
  setActiveTab: (t: "buy" | "sell") => void;
}) {
  return (
    <div
      className={`flex flex-col mb-[-2px] flex-1 cursor-pointer justify-center border-b-2 p-4 ${
        activeTab === "buy"
          ? "border-b-greenBorder bg-greenBackgroundTransparent"
          : "border-b-baseBorderMed hover:border-b-baseBorderFocus"
      }`}
      onClick={() => setActiveTab("buy")}
    >
      <p className="text-center text-sm font-semibold text-greenText">Buy</p>
    </div>
  );
}

function SellButton({
  activeTab,
  setActiveTab,
}: {
  activeTab: "buy" | "sell";
  setActiveTab: (t: "buy" | "sell") => void;
}) {
  return (
    <div
      className={`flex flex-col mb-[-2px] flex-1 cursor-pointer justify-center border-b-2 p-4 ${
        activeTab === "sell"
          ? "border-b-redBorder bg-redBackgroundTransparent"
          : "border-b-baseBorderMed hover:border-b-baseBorderFocus"
      }`}
      onClick={() => setActiveTab("sell")}
    >
      <p className="text-center text-sm font-semibold text-redText">Sell</p>
    </div>
  );
}
