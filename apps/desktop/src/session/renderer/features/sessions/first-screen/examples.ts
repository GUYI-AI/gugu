import type { SupportedLocale } from '@gugu/session-shared/format';
import homepageEn from '@/assets/first-screen/homepage-en.jpg';
import homepageEnPhone from '@/assets/first-screen/homepage-en-phone.jpg';
import homepagePhone from '@/assets/first-screen/homepage-phone.jpg';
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

export type FirstScreenExample = {
  id: ExampleId;
  name: 'firstScreen.sales.name' | 'firstScreen.homepage.name' | 'firstScreen.vacuums.name';
  prompt: 'firstScreen.sales.prompt' | 'firstScreen.homepage.prompt' | 'firstScreen.vacuums.prompt';
  /** A picture of what the example's real run in that language produced. */
  picture: Record<SupportedLocale, string>;
  /** The phone has no right side and no folder: the data goes with the words, the result comes in the conversation. */
  phonePrompt: 'firstScreen.sales.phonePrompt' | 'firstScreen.homepage.phonePrompt' | 'firstScreen.vacuums.phonePrompt';
  /** The part of that picture that can be read at a phone's width. */
  phonePicture: Record<SupportedLocale, string>;
  /** Line icon paths, 24 × 24. */
  icon: string;
};

export const FIRST_SCREEN_EXAMPLES: readonly FirstScreenExample[] = [
  { id: 'sales', name: 'firstScreen.sales.name', prompt: 'firstScreen.sales.prompt', picture: { 'zh-CN': sales, 'en-US': salesEn },
    phonePrompt: 'firstScreen.sales.phonePrompt', phonePicture: { 'zh-CN': salesPhone, 'en-US': salesEnPhone },
    icon: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6' },
  { id: 'homepage', name: 'firstScreen.homepage.name', prompt: 'firstScreen.homepage.prompt', picture: { 'zh-CN': homepage, 'en-US': homepageEn },
    phonePrompt: 'firstScreen.homepage.phonePrompt', phonePicture: { 'zh-CN': homepagePhone, 'en-US': homepageEnPhone },
    icon: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM3 9h18M7 13h5M7 16h8' },
  { id: 'vacuums', name: 'firstScreen.vacuums.name', prompt: 'firstScreen.vacuums.prompt', picture: { 'zh-CN': vacuums, 'en-US': vacuumsEn },
    phonePrompt: 'firstScreen.vacuums.phonePrompt', phonePicture: { 'zh-CN': vacuumsPhone, 'en-US': vacuumsEnPhone },
    icon: 'M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z' },
];
