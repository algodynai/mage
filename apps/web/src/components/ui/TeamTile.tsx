import { teamHue } from "../../lib/team-color";
import { TeamIcon } from "../TeamIcon";
import "./TeamTile.css";

/**
 * A team's color and icon as a tile: square for a list, round for a chip. The tile only passes the team's hue to
 * the CSS, which holds the light and dark colors. A team with no color, or a gray one, draws gray.
 */
export function TeamTile(props: { color: string | null; icon: string | null; size?: 20 | 24 | 32 | 44; shape?: "square" | "round" }) {
  const size = () => props.size ?? 32;
  const hue = () => teamHue(props.color);
  return <span class="ui-team-tile" aria-hidden="true" data-tone={hue() === undefined ? "gray" : "hue"}
    style={{
      width: `${size()}px`, height: `${size()}px`,
      "border-radius": props.shape === "round" ? "var(--r-full)" : "var(--r-md)",
      "--team-glyph": size() === 44 ? "20px" : size() === 20 ? "16px" : `${size() / 2}px`,
      ...(hue() === undefined ? {} : { "--team-hue": hue() }),
    }}>
    <TeamIcon value={props.icon ?? ""} />
  </span>;
}
