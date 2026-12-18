import axios from "axios";
import { Depth, KLine, Ticker, Trade } from "./types";

// Points to this application's own Express API server
const BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000/api/v1";

export async function getTicker(market: string): Promise<Ticker> {
  const response = await axios.get(`${BASE_URL}/tickers?symbol=${market}`);
  if (Array.isArray(response.data)) {
    const ticker = response.data.find((t: Ticker) => t.symbol === market);
    if (!ticker) {
      throw new Error(`No ticker found for ${market}`);
    }
    return ticker;
  }
  return response.data;
}

export async function getTickers(): Promise<Ticker[]> {
  const response = await axios.get(`${BASE_URL}/tickers`);
  return response.data;
}

export async function getDepth(market: string): Promise<Depth> {
  const response = await axios.get(`${BASE_URL}/depth?symbol=${market}`);
  return response.data;
}

export async function getTrades(market: string, limit = 50): Promise<Trade[]> {
  const response = await axios.get(
    `${BASE_URL}/trades?symbol=${market}&limit=${limit}`
  );
  return Array.isArray(response.data) ? response.data : [];
}

export async function getKlines(
  market: string,
  interval: string,
  startTime: number,
  endTime: number
): Promise<KLine[]> {
  const response = await axios.get(
    `${BASE_URL}/klines?symbol=${market}&interval=${interval}&startTime=${startTime}&endTime=${endTime}`
  );
  const data: KLine[] = Array.isArray(response.data) ? response.data : [];
  return data.sort(
    (x, y) => new Date(x.end).getTime() - new Date(y.end).getTime()
  );
}

export async function placeOrder(params: {
  market: string;
  price: string;
  quantity: string;
  side: "buy" | "sell";
  userId: string;
  idempotencyKey?: string;
}) {
  const headers: Record<string, string> = {};
  if (params.idempotencyKey) {
    headers["Idempotency-Key"] = params.idempotencyKey;
  }
  const response = await axios.post(`${BASE_URL}/order`, params, { headers });
  return response.data;
}

export async function cancelOrder(params: {
  orderId: string;
  market: string;
  userId: string;
}) {
  const response = await axios.delete(`${BASE_URL}/order`, { data: params });
  return response.data;
}

export async function getOpenOrders(market: string, userId: string) {
  const response = await axios.get(
    `${BASE_URL}/order/open?market=${market}&userId=${userId}`
  );
  return response.data;
}
