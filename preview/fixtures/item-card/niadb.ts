import type { CardView } from "../../../src/item-card";
import fallback from "./no-prices";

export default {
  ...fallback,
  card: {
    ...fallback.card,
    market: [{ id: "niadb:windia:usual-price", name: "Usual price", price: { mesos: 1_234, setAtUnixMs: 1_792_900_000_000 } }],
  },
} satisfies CardView;
