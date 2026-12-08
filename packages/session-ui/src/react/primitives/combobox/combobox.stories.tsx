import type { Meta, StoryObj } from '@storybook/react-vite';
import { Box } from '../box';
import { Combobox } from './combobox';
import * as s from '@session-ui/react/story-layout.css';

const meta: Meta = {
  title: 'Primitives/Combobox',
  parameters: { layout: 'centered' },
};

export default meta;
type Story = StoryObj;

const FRUITS = ['Apple', 'Banana', 'Cherry', 'Grape', 'Mango', 'Orange', 'Peach', 'Plum'];
const VEGGIES = ['Carrot', 'Celery', 'Pea', 'Spinach', 'Tomato', 'Zucchini'];

export const Default: Story = {
  render: () => (
    <Box className={s.w64}>
      <Combobox.Root items={FRUITS}>
        <Combobox.Trigger>Fruit</Combobox.Trigger>
        <Combobox.Content>
          <Combobox.Input placeholder="Search fruits…" />
          <Combobox.List>
            {(fruit: string) => (
              <Combobox.Item key={fruit} value={fruit}>
                {fruit}
              </Combobox.Item>
            )}
          </Combobox.List>
        </Combobox.Content>
      </Combobox.Root>
    </Box>
  ),
};

export const WithGroups: Story = {
  render: () => (
    <Box className={s.w64}>
      <Combobox.Root>
        <Combobox.Trigger>Food</Combobox.Trigger>
        <Combobox.Content>
          <Combobox.Input placeholder="Search foods…" />
          <Combobox.List>
            <Combobox.Group label="Fruits">
              {FRUITS.map((item) => (
                <Combobox.Item key={item} value={item}>
                  {item}
                </Combobox.Item>
              ))}
            </Combobox.Group>
            <Combobox.Separator />
            <Combobox.Group label="Vegetables">
              {VEGGIES.map((item) => (
                <Combobox.Item key={item} value={item}>
                  {item}
                </Combobox.Item>
              ))}
            </Combobox.Group>
          </Combobox.List>
        </Combobox.Content>
      </Combobox.Root>
    </Box>
  ),
};

export const Disabled: Story = {
  render: () => (
    <Box className={s.w64}>
      <Combobox.Root disabled>
        <Combobox.Trigger>Disabled combobox</Combobox.Trigger>
        <Combobox.Content>
          <Combobox.List>
            {FRUITS.map((fruit) => (
              <Combobox.Item key={fruit} value={fruit}>
                {fruit}
              </Combobox.Item>
            ))}
          </Combobox.List>
        </Combobox.Content>
      </Combobox.Root>
    </Box>
  ),
};
