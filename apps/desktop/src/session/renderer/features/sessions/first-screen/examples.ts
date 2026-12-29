import type { SupportedLocale } from '@gugu/session-shared/format';
import homepageEn from '@/assets/first-screen/homepage-en.jpg';
import homepage from '@/assets/first-screen/homepage.jpg';
import salesEn from '@/assets/first-screen/sales-en.jpg';
import sales from '@/assets/first-screen/sales.jpg';
import vacuumsEn from '@/assets/first-screen/vacuums-en.jpg';
import vacuums from '@/assets/first-screen/vacuums.jpg';
import type { ExampleId } from '@shared/core/app/first-screen';

export type FirstScreenExample = {
  id: ExampleId;
  name: 'firstScreen.sales.name' | 'firstScreen.homepage.name' | 'firstScreen.vacuums.name';
  prompt: 'firstScreen.sales.prompt' | 'firstScreen.homepage.prompt' | 'firstScreen.vacuums.prompt';
  /** The phone's words: its agent opens no folder and shows nothing beside the conversation, so the data is in the words and the result in the reply. */
  phonePrompt: `firstScreen.${ExampleId}.phonePrompt`;
  /** A picture of what the example's real run in that language produced. */
  picture: Record<SupportedLocale, string>;
  /** Line icon paths, 24 × 24. */
  icon: string;
};

export const FIRST_SCREEN_EXAMPLES: readonly FirstScreenExample[] = [
  { id: 'sales', name: 'firstScreen.sales.name', prompt: 'firstScreen.sales.prompt', phonePrompt: 'firstScreen.sales.phonePrompt', picture: { 'zh-CN': sales, 'en-US': salesEn },
    icon: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6' },
  { id: 'homepage', name: 'firstScreen.homepage.name', prompt: 'firstScreen.homepage.prompt', phonePrompt: 'firstScreen.homepage.phonePrompt', picture: { 'zh-CN': homepage, 'en-US': homepageEn },
    icon: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM3 9h18M7 13h5M7 16h8' },
  { id: 'vacuums', name: 'firstScreen.vacuums.name', prompt: 'firstScreen.vacuums.prompt', phonePrompt: 'firstScreen.vacuums.phonePrompt', picture: { 'zh-CN': vacuums, 'en-US': vacuumsEn },
    icon: 'M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z' },
];
