/**
 * @resume-studio/intelligence — deterministic career-intelligence core. Pure functions only: no I/O, no model
 * calls. Model-based steps (requirement extraction refinement, semantic entailment, drafting) call into these
 * functions so evidence gating, counting and scoring stay outside model control.
 */
export * from './answers';
export * from './copilot';
export * from './dates';
export * from './interview';
export * from './keywords';
export * from './matching';
export * from './omission';
export * from './radar';
export * from './requirements';
export * from './scoring';
export * from './taxonomy';
