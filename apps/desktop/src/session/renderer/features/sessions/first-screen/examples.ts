import type { SupportedLocale } from '@gugu/session-shared/format';
import homepageEn from '@/assets/first-screen/homepage-en.jpg';
import dinnersEnPhone from '@/assets/first-screen/dinners-en-phone.jpg';
import dinnersPhone from '@/assets/first-screen/dinners-phone.jpg';
import homepage from '@/assets/first-screen/homepage.jpg';
import salesEn from '@/assets/first-screen/sales-en.jpg';
import salesEnPhone from '@/assets/first-screen/sales-en-phone.jpg';
import salesPhone from '@/assets/first-screen/sales-phone.jpg';
import sales from '@/assets/first-screen/sales.jpg';
import vacuumsEn from '@/assets/first-screen/vacuums-en.jpg';
import vacuumsEnPhone from '@/assets/first-screen/vacuums-en-phone.jpg';
import vacuumsPhone from '@/assets/first-screen/vacuums-phone.jpg';
import vacuums from '@/assets/first-screen/vacuums.jpg';
import type { ExampleId } from '@shared/core/app/first-screen';

type Example<Id extends string, Words extends string> = {
  id: Id;
  name: `firstScreen.${Id}.name`;
  prompt: Words;
  /** A picture of what the example's real run in that language produced. */
  picture: Record<SupportedLocale, string>;
  /** Line icon paths, 24 × 24. */
  icon: string;
};
export type FirstScreenExample = Example<ExampleId, `firstScreen.${ExampleId}.prompt`>;
type PhoneExampleId = 'sales' | 'dinners' | 'vacuums';
export type PhoneExample = Example<PhoneExampleId, `firstScreen.${PhoneExampleId}.phonePrompt`>;

export const FIRST_SCREEN_EXAMPLES: readonly FirstScreenExample[] = [
  { id: 'sales', name: 'firstScreen.sales.name', prompt: 'firstScreen.sales.prompt', picture: { 'zh-CN': sales, 'en-US': salesEn },
    icon: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6' },
  { id: 'homepage', name: 'firstScreen.homepage.name', prompt: 'firstScreen.homepage.prompt', picture: { 'zh-CN': homepage, 'en-US': homepageEn },
    icon: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM3 9h18M7 13h5M7 16h8' },
  { id: 'vacuums', name: 'firstScreen.vacuums.name', prompt: 'firstScreen.vacuums.prompt', picture: { 'zh-CN': vacuums, 'en-US': vacuumsEn },
    icon: 'M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z' },
];

/** The phone's: its agent opens no folder and shows nothing beside the conversation, so the data is in the words and the result in the reply. */
export const PHONE_EXAMPLES: readonly PhoneExample[] = [
  { id: 'sales', name: 'firstScreen.sales.name', prompt: 'firstScreen.sales.phonePrompt', picture: { 'zh-CN': salesPhone, 'en-US': salesEnPhone },
    icon: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6' },
  { id: 'dinners', name: 'firstScreen.dinners.name', prompt: 'firstScreen.dinners.phonePrompt', picture: { 'zh-CN': dinnersPhone, 'en-US': dinnersEnPhone },
    icon: 'M7 3v7a3 3 0 0 1-3-3V3M7 10v11M10 3v4a3 3 0 0 1-3 3M17 3c-2 1.5-3 4-3 7v3h3M17 3v18' },
  { id: 'vacuums', name: 'firstScreen.vacuums.name', prompt: 'firstScreen.vacuums.phonePrompt', picture: { 'zh-CN': vacuumsPhone, 'en-US': vacuumsEnPhone },
    icon: 'M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z' },
];
