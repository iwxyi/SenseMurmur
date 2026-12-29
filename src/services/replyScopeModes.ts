import { isRoomTemplateAvailableForStandardUsers, isRoomTemplatePreset, listAvailableRoomTemplates } from './roomTemplates';

const english: Record<string, string> = {
  open_chat: 'Group chat', story_reader: 'Story', opinion_review: 'Opinion review', learning_progress: 'Study',
  roundtable_review: 'Roundtable', role_debate: 'Debate', courtroom_deliberation: 'Courtroom debate',
  expert_review: 'Expert review', public_inquiry: 'Public inquiry', brainstorm_workshop: 'Brainstorming',
  retrospective_room: 'Retrospective', interview_prep: 'Interview practice', writing_coach: 'Writing coach',
  single_agent_workflow: 'Single agent', research_agent_room: 'Research assistant', multi_agent_workflow: 'Agent team',
  startup_war_room: 'Startup strategy', content_studio: 'Content studio', board_game: 'Board game',
  chess_study_board: 'Chess review', werewolf: 'Werewolf', social_deduction_party: 'Social deduction',
  murder_mystery: 'Murder mystery', courtroom_case: 'Court case', social_simulation: 'World simulation',
};

type Mode = { id: string; name: string; planned: boolean; aliases: string[] };

export function replyScopeModes(options: { developerMode: boolean; agentEntitled: boolean; isZh: boolean }) {
  const { isZh, agentEntitled } = options;
  const modes: Mode[] = [];
  // Permissions are keyed by scenario, so templates sharing one scenario share one row.
  for (const template of listAvailableRoomTemplates(options)) {
    if (isRoomTemplatePreset(template)) continue;
    const id = template.sessionKind.scenarioId;
    const name = isZh ? template.label : english[template.key] ?? template.label;
    const group = modes.find(item => item.id === id);
    if (group) group.aliases.push(name);
    else modes.push({ id, name, planned: !isRoomTemplateAvailableForStandardUsers(template), aliases: [] });
  }
  // These chat types are created outside the group template picker.
  for (const [id, name] of [
    ['direct-chat', isZh ? '单聊' : 'Direct chat'],
    ['ai-private-thread', isZh ? '私聊' : 'Private chat'],
    ['general-assistant', isZh ? '普通助手' : 'Assistant'],
    ...(agentEntitled ? [['agent', 'Agent']] : []),
  ]) modes.push({ id, name, planned: false, aliases: [] });
  return modes;
}
