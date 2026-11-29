import { TextField, type AutocompleteInputChangeReason } from "@mui/material";
import { useTranslation } from "react-i18next";

import { usePaintOptions } from "../graphql/detail-hooks";
import type { Paint } from "../types";

import { PaintPickerOption, type PaintOption } from "./PaintPickerOption";
import { StableAutocomplete } from "./StableAutocomplete";

export type { PaintOption } from "./PaintPickerOption";

type PickerProps<T extends PaintOption> = {
  excludedIds: string[];
  query: string;
  onQueryChange: (value: string) => void;
  onChoose: (paint: T) => void;
};

export function PaintAutocomplete(props: PickerProps<Paint>) {
  const { t } = useTranslation("components");
  const { items, loading, error } = usePaintOptions(props.query, props.excludedIds);
  // Server projections contain the complete picker paint, not caller snapshot pages.
  const options = items.map((paint) => ({
    ...paint,
    sourceName: paint.sourceName ?? undefined,
  }));
  return (
    <PaintAutocompleteView
      options={options}
      value={null}
      query={props.query}
      onInputChange={(value, reason) => {
        if (reason === "input" || reason === "clear") props.onQueryChange(value);
      }}
      onChange={(paint) => {
        if (paint) props.onChoose(paint);
      }}
      label={t("addPaint")}
      placeholder={t("searchPaintBrandOrRange")}
      loading={loading}
      error={error}
    />
  );
}

/** Shared server-filtered picker UI; callers own selection and input reset policy. */
export function PaintAutocompleteView<T extends PaintOption>({
  options,
  value,
  query,
  onInputChange,
  onChange,
  label,
  placeholder,
  loading,
  error,
}: {
  options: T[];
  value: T | null;
  query: string;
  onInputChange: (value: string, reason: AutocompleteInputChangeReason) => void;
  onChange: (paint: T | null) => void;
  label: string;
  placeholder: string;
  loading?: boolean;
  error?: Error | null;
}) {
  const { t } = useTranslation("components");
  return (
    <StableAutocomplete<T>
      fullWidth
      size="small"
      openOnFocus
      autoHighlight
      sx={{ minWidth: 0, flex: 1 }}
      value={value}
      inputValue={query}
      options={options}
      filterOptions={(rows) => rows}
      getOptionLabel={(paint) => paint.name}
      getOptionKey={(paint) => paint.id}
      isOptionEqualToValue={(option, selected) => option.id === selected.id}
      loading={loading}
      noOptionsText={error ? t("couldNotLoadPaintsTryChangingTheSearch") : t("noMorePaintsMatch")}
      onInputChange={(_, input, reason) => onInputChange(input, reason)}
      onChange={(_, paint) => onChange(paint)}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder={placeholder}
          sx={{ "& .MuiInputLabel-root.Mui-focused:not(.Mui-error)": { color: "var(--brand-text)" } }}
          error={Boolean(error)}
          helperText={error?.message}
        />
      )}
      renderOption={(props, paint) => {
        const { key, ...optionProps } = props;
        return <PaintPickerOption key={key} paint={paint} optionProps={optionProps} />;
      }}
    />
  );
}
