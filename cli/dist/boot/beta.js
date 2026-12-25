const BETA_COMMANDS = {
    login: "FLISK_BETA_SHIP",
    logout: "FLISK_BETA_SHIP",
    ship: "FLISK_BETA_SHIP",
};
/** A spec that hands every argument, `--help` included, to the real command module. */
function forwardingSpec(name) {
    return {
        name,
        path: [name],
        description: "",
        aliases: [],
        hidden: true,
        hasAction: true,
        helpOptionDisabled: true,
        allowUnknown: true,
        passThrough: false,
        positionalOptions: false,
        allowExcessArguments: true,
        options: [],
        arguments: [{ name: "args", description: "", required: false, variadic: true }],
        helpTexts: {},
        subcommands: [],
    };
}
/** The specs of the beta commands this environment turned on. */
export function enabledBetaSpecs(env = process.env) {
    return Object.entries(BETA_COMMANDS)
        .filter(([, variable]) => env[variable] === "1")
        .map(([name]) => forwardingSpec(name));
}
