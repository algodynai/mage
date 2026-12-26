const TEAM_OWNER = "team:";

/** The owner of the runs of a team job or webhook of one agent. No user ID has this form. */
export const teamRunOwner = (agentId: string) => TEAM_OWNER + agentId;
export const teamRunAgent = (owner: string) => owner.startsWith(TEAM_OWNER) ? owner.slice(TEAM_OWNER.length) : undefined;
