// The features of the pull request pane that are not in main.js. main.js calls the members of
// each one (all are optional) and catches what they throw, so one feature cannot break the pane.

import files from "./feature-files.js";
import agent from "./feature-agent.js";
import ship from "./feature-ship.js";

export const features = [files, agent, ship];
