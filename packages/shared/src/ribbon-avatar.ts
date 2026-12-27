import { z } from "zod";
import { ribbonColors, ribbonMoods, ribbonShapes } from "./ribbon-avatar-wire.js";

export {
  agentIdFromName,
  decodeRibbonAvatar,
  encodeRibbonAvatar,
  isRibbonAvatar,
  ribbonColors,
  ribbonMoods,
  ribbonShapes,
  type RibbonAvatar,
} from "./ribbon-avatar-wire.js";

export const ribbonAvatarSchema = z.object({
  shape: z.enum(ribbonShapes),
  mood: z.enum(ribbonMoods),
  color: z.enum(ribbonColors),
}).strict();
