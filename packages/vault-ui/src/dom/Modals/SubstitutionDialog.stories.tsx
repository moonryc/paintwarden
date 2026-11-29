import { ApolloClient, ApolloLink, InMemoryCache } from "@apollo/client";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState, type ReactNode } from "react";
import { Observable } from "rxjs";
import { expect, fn, screen, waitFor, within } from "storybook/test";

import { VaultInvalidationController } from "../graphql/invalidation";
import { VaultGraphQLContext, VaultGraphQLProvider } from "../graphql/provider";
import { i18n, languages } from "../i18n";
import { paints, vault } from "../storybook/fixtures";
import { mockApi } from "../storybook/mock-api";
import { theme } from "../theme";

import { SubstitutionDialog } from "./SubstitutionDialog";

const meta = {
  title: "Dialogs/SubstitutionDialog",
  component: SubstitutionDialog,
  args: { paint: paints.royalBlue, onClose: fn() },
  argTypes: { paint: { control: false } },
  parameters: { docs: { story: { inline: false, iframeHeight: 640 } } },
} satisfies Meta<typeof SubstitutionDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

// Royal Blue has a saved mix in the sample vault.
const serverPaint = {
  ...paints.skyBlue,
  id: "server-ingredient",
  name: "Server-only ingredient",
  sourceName: null,
  sourceLogoUrl: null,
  inventory: null,
  available: true,
  hasActiveSubstitution: false,
  brokenReason: null,
  missingStock: false,
  brokenSubstitution: false,
  activeSubstitution: null,
};
const extraPaint = { ...serverPaint, id: "extra-ingredient", name: "Extra ingredient" };
const revision = { epoch: "storybook", seq: "1" };
const pageInfo = (hasNextPage = false) => ({ hasNextPage, endCursor: hasNextPage ? "next" : null });
const ingredientsPage = (complete: boolean) => ({
  nodes: [
    { paint: serverPaint, parts: 2, sortOrder: 0 },
    ...(complete ? [{ paint: extraPaint, parts: 1, sortOrder: 1 }] : []),
  ],
  totalCount: 2,
  pageInfo: pageInfo(!complete),
});

function ApolloFixture({
  children,
  failFirst = false,
  failCreate = false,
}: {
  children: ReactNode;
  failFirst?: boolean;
  failCreate?: boolean;
}) {
  const [failure] = useState(() => ({ remaining: failFirst ? 1 : 0, creates: failCreate ? 1 : 0 }));
  const [scope] = useState(() => ({
    controller: new VaultInvalidationController(),
    client: new ApolloClient({
      cache: new InMemoryCache(),
      link: new ApolloLink(
        (operation) =>
          new Observable((observer) => {
            if (failure.remaining > 0 && operation.operationName === "PaintDetails") {
              failure.remaining -= 1;
              observer.error(new Error("Could not load saved substitutions"));
              return;
            }
            if (operation.operationName === "CreateSubstitution" && failure.creates > 0) {
              failure.creates -= 1;
              observer.error(new Error("Substitution could not be saved"));
              return;
            }
            const laterPage = !!operation.variables.substitutionsAfter;
            const mix = {
              id: laterPage ? "late-default" : "server-mix",
              targetPaintId: paints.royalBlue.id,
              name: laterPage ? "Late default mix" : "Server mix",
              isDefault: laterPage,
              available: true,
              brokenReason: null,
              ingredients: ingredientsPage(false),
            };
            let data;
            const mutations: Record<string, string> = {
              CreateSubstitution: "createSubstitution",
              SetSubstitutionDefault: "setSubstitutionDefault",
              DeleteSubstitution: "deleteSubstitution",
            };
            const mutation = mutations[operation.operationName ?? ""];
            if (mutation) {
              data = {
                [mutation]: {
                  revision,
                  invalidatedFamilies: ["PAINT", "OPTIONS", "HOME", "MINIATURES", "WISHLIST"],
                  substitutionId: "saved-server-mix",
                  clientMutationId: operation.variables.clientMutationId,
                },
              };
            } else if (operation.operationName === "PaintPickerOptions") {
              const excludes = operation.variables.excludeIds as string[];
              data = {
                paintOptions: { revision, items: excludes.includes(serverPaint.id) ? [] : [serverPaint] },
              };
            } else if (operation.operationName === "PaintSubstitutionIngredients") {
              data = {
                substitution: {
                  revision,
                  substitution: {
                    id: String(operation.variables.id),
                    ingredients: {
                      nodes: [{ paint: extraPaint, parts: 1, sortOrder: 1 }],
                      totalCount: 2,
                      pageInfo: pageInfo(),
                    },
                  },
                },
              };
            } else {
              data = {
                paint: {
                  revision,
                  paint: {
                    ...serverPaint,
                    ...paints.royalBlue,
                    activeSubstitution: { id: "late-default", name: "Late default mix" },
                  },
                  substitutions: { nodes: [mix], totalCount: 2, pageInfo: pageInfo(!laterPage) },
                  usedBy: { nodes: [], totalCount: 0, pageInfo: pageInfo() },
                },
              };
            }
            observer.next({ data });
            observer.complete();
          }),
      ),
    }),
  }));
  useEffect(
    () => () => {
      scope.client.stop();
      scope.controller.dispose();
    },
    [scope],
  );
  return <VaultGraphQLContext.Provider value={scope}>{children}</VaultGraphQLContext.Provider>;
}

export const ApolloServerData: Story = {
  decorators: [
    (Story) => (
      <ApolloFixture>
        <Story />
      </ApolloFixture>
    ),
  ],
  parameters: { vault: { ...vault, catalog: [], paintSubstitutions: [], paintSubstitutionIngredients: [] } },
  play: async ({ userEvent }) => {
    await waitFor(() => expect(screen.getByText("Server mix")).toBeVisible());
    // The original default action remains enabled even when the active mix is on a later page.
    await expect(screen.getAllByRole("button", { name: "Make default" })[0]).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Load more ingredients" }));
    await expect(await screen.findByText("2× Server-only ingredient + 1× Extra ingredient")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more substitutions" }));
    await expect(await screen.findByText("Late default mix")).toBeVisible();
    await expect(screen.queryByRole("button", { name: "Load more substitutions" })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Recipe name" }), "New server mix");
    await userEvent.type(screen.getByRole("combobox", { name: "Ingredient paint" }), "Server");
    await userEvent.click(
      await screen.findByRole("option", {
        name: `${serverPaint.name} ${serverPaint.brand} · ${serverPaint.range}`,
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    // Selected paints remain local after the server excludes them from the next options result.
    await expect(screen.getByRole("button", { name: `Remove ${serverPaint.name}` })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Save substitution" }));
    await expect(screen.getByRole("textbox", { name: "Recipe name" })).toHaveValue("");
    await expect(
      screen.queryByRole("button", { name: `Remove ${serverPaint.name}` }),
    ).not.toBeInTheDocument();
  },
};

export const ApolloRetry: Story = {
  decorators: [
    (Story) => (
      <ApolloFixture failFirst>
        <Story />
      </ApolloFixture>
    ),
  ],
  play: async ({ userEvent }) => {
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Could not load saved substitutions"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Server mix")).toBeVisible());
    await expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
};

export const ApolloSaveFailureRetainsDraft: Story = {
  decorators: [
    (Story) => (
      <ApolloFixture failCreate>
        <Story />
      </ApolloFixture>
    ),
  ],
  play: async ({ userEvent }) => {
    await waitFor(() => expect(screen.getByText("Server mix")).toBeVisible());
    const name = screen.getByRole("textbox", { name: "Recipe name" });
    await userEvent.type(name, "Retry this mix");
    await userEvent.type(screen.getByRole("combobox", { name: "Ingredient paint" }), "Server");
    await userEvent.click(
      await screen.findByRole("option", {
        name: `${serverPaint.name} ${serverPaint.brand} · ${serverPaint.range}`,
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    const save = screen.getByRole("button", { name: "Save substitution" });
    await userEvent.click(save);
    await expect(name).toHaveValue("Retry this mix");
    await expect(screen.getByRole("button", { name: `Remove ${serverPaint.name}` })).toBeVisible();
    await expect(save).toBeEnabled();
    await userEvent.click(save);
    await expect(name).toHaveValue("");
    await expect(
      screen.queryByRole("button", { name: `Remove ${serverPaint.name}` }),
    ).not.toBeInTheDocument();
  },
};

const pickerDecorators: NonNullable<Story["decorators"]> = [
  mockApi(),
  (Story) => (
    <VaultGraphQLProvider>
      <Story />
    </VaultGraphQLProvider>
  ),
];

/** Rich rows, server-side paint/brand/range search, keyboard selection and exclusions. */
export const RichIngredientPicker: Story = {
  decorators: pickerDecorators,
  play: async ({ userEvent }) => {
    const picker = screen.getByRole("combobox", { name: "Ingredient paint" });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    const first = await screen.findByRole("option", { name: /Abyss Black Example Paints · Base/ });
    await expect(first.querySelector("b")).toHaveTextContent("Abyss Black");
    await expect(first.querySelector("small")).toHaveTextContent("Example Paints · Base");
    await expect(first.querySelector('[style*="background-color"]')).toHaveStyle({
      backgroundColor: "#1f1c1d",
    });
    // The shared picker opens and highlights the first paint on focus.
    await expect(picker).toHaveAttribute("aria-activedescendant", first.id);
    await userEvent.type(picker, "Example Paints Layer");
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: /Abyss Black/ })).not.toBeInTheDocument(),
    );
    await expect(await screen.findByRole("option", { name: /Sky Blue/ })).toBeVisible();
    await userEvent.clear(picker);
    await userEvent.type(picker, "sky blue");
    const blue = await screen.findByRole("option", { name: /Sky Blue/ });
    await waitFor(() => expect(picker).toHaveAttribute("aria-activedescendant", blue.id));
    await userEvent.keyboard("{Enter}");
    await expect(picker).toHaveValue("Sky Blue");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await expect(picker).toHaveValue("");
    await expect(screen.getByRole("button", { name: "Remove Sky Blue" })).toBeVisible();
    await userEvent.click(picker);
    await expect(await screen.findByRole("option", { name: /Abyss Black/ })).toBeVisible();
    await expect(screen.queryByRole("option", { name: /Sky Blue|Royal Blue/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
  },
};

/** Leaves the list open for visual review at desktop and actual phone viewport widths. */
export const OpenIngredientPicker: Story = {
  decorators: pickerDecorators,
  play: async ({ userEvent }) => {
    const picker = screen.getByRole("combobox", { name: "Ingredient paint" });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    await expect(await screen.findByRole("option", { name: /Abyss Black/ })).toBeVisible();
  },
};

const phoneTheme = createTheme({
  ...theme,
  breakpoints: { values: { ...theme.breakpoints.values, sm: 10000 } },
  components: {
    ...theme.components,
    MuiDialog: {
      ...theme.components?.MuiDialog,
      styleOverrides: {
        ...theme.components?.MuiDialog?.styleOverrides,
        paperFullScreen: { width: "min(100%, 320px)", marginInline: "auto" },
      },
    },
  },
});

export const MobileGerman: Story = {
  parameters: { locale: "de" },
  decorators: [
    ...pickerDecorators,
    (Story) => (
      <ThemeProvider theme={phoneTheme}>
        <Story />
      </ThemeProvider>
    ),
  ],
  play: async ({ userEvent }) => {
    const picker = screen.getByRole("combobox", { name: i18n.t("components:ingredientPaint") });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    await expect(await screen.findByRole("option", { name: /Abyss Black/ })).toBeVisible();
    const add = screen.getByRole("button", { name: i18n.t("components:add") });
    await expect(add).toHaveStyle({ whiteSpace: "nowrap", flexShrink: "0" });
    const text = document.createRange();
    text.selectNodeContents(add);
    await expect(text.getBoundingClientRect().height).toBeLessThanOrEqual(
      parseFloat(getComputedStyle(add).lineHeight) + 1,
    );
  },
};

/** Every shipped locale plus pseudo-localization, in a deterministic 320px phone sheet. */
export const MobileAllLanguages: Story = {
  decorators: MobileGerman.decorators,
  play: async ({ userEvent }) => {
    const original = i18n.language;
    const initialPicker = screen.getByRole("combobox", { name: i18n.t("components:ingredientPaint") });
    await waitFor(() => expect(initialPicker).toBeEnabled());
    await userEvent.click(initialPicker);
    await userEvent.click(await screen.findByRole("option", { name: /Abyss Black/ }));
    try {
      for (const language of [...languages.map(({ code }) => code), "en-XA"]) {
        await i18n.changeLanguage(language);
        await waitFor(() =>
          expect(screen.getByRole("combobox", { name: i18n.t("components:ingredientPaint") })).toBeEnabled(),
        );
        const add = screen.getByRole("button", { name: i18n.t("components:add") });
        const picker = screen.getByRole("combobox", { name: i18n.t("components:ingredientPaint") });
        await expect(add).toHaveStyle({ whiteSpace: "nowrap", flexShrink: "0" });
        const text = document.createRange();
        text.selectNodeContents(add);
        await expect(text.getBoundingClientRect().height, language).toBeLessThanOrEqual(
          parseFloat(getComputedStyle(add).lineHeight) + 1,
        );
        const dialog = screen.getByRole("dialog");
        await expect(add.getBoundingClientRect().right, language).toBeLessThanOrEqual(
          dialog.getBoundingClientRect().right,
        );
        await expect(picker.getBoundingClientRect().width, language).toBeGreaterThan(40);
        await expect(within(dialog).getByRole("button", { name: i18n.t("components:add") })).toBeEnabled();
      }
    } finally {
      await i18n.changeLanguage(original);
    }
  },
};
