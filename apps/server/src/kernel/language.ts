// The languages the settings name: what Atlas and the agents write to the owner in, and what agents write files in.
const LANGUAGES: Record<string, string> = {
  de: 'German', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', nl: 'Dutch', pl: 'Polish', pt: 'Portuguese', sv: 'Swedish', da: 'Danish',
};

/** "de" or "de-AT" → "German"; whatever else stands there is taken as the name of a language. */
export const languageName = (code: string) => (/^[a-z]{2}(-|$)/i.test(code) ? LANGUAGES[code.slice(0, 2).toLowerCase()] : undefined) ?? code;

/** What an agent is told about languages. files: '' = the one the project already uses. */
export function languageRules(owner: string, files: string): string {
  const to = languageName(owner);
  return [
    `Write everything the owner reads from you in ${to}${to === 'German' ? ' (say du, never Sie)' : ''}: messages, questions, plans and the closing report, also where this context, the task or a file is in another language.`,
    files
      ? `Write what you add to the project (files, documentation, code comments, commit messages) in ${languageName(files)}. Text that is there already keeps its language unless the task is to translate it, and so do the texts a product shows its users. Where the project's own instructions name another language, they go first.`
      : 'What you add to the project (files, documentation, code comments, commit messages) is in the language the project already uses.',
  ].join(' ');
}
