import type { CharacterId } from "../../characterBus";
import type { Spec } from "../rig";
import { CORE } from "./core";
import { FANTASY } from "./fantasy";
import { FARM } from "./farm";
import { FURRY } from "./furry";
import { ODD } from "./odd";

/**
 * NeverMiss's characters: each one is a short description the rig turns
 * into a soft 3D head (see rig.ts). Our own designs, not Apple's.
 */
export const SPECS = { ...CORE, ...FURRY, ...FARM, ...FANTASY, ...ODD } as Record<CharacterId, Spec>;
