import { view } from "./_base";
import waiting from "./waiting";

/** The first pickup has a readable quantity before a name or hourly rate is available. */
export default view(
  {
    ...waiting.tracking,
    state: "warmingUp",
    loot: { mesos: 88, mesosPerHour: null, items: [], itemsTotal: 1 },
  },
  { lootOpen: true },
);
