import type { CardView } from "../../../src/item-card";
import fallback from "./no-prices";

export default {
  ...fallback,
  card: {
    ...fallback.card,
    market: [
      { id: "cozy:windia:usual-price", name: "Cozy Markets 常见价", price: { mesos: 1_234, setAtUnixMs: 1_792_900_000_000 } },
      { id: "cozy:zenith:usual-price", name: "Cozy Markets Zenith 常见价", price: null },
    ],
  },
} satisfies CardView;
