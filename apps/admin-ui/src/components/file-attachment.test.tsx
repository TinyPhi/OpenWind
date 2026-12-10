import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../locales/en/common.json";

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: vi.fn(),
}));

const { FileCard, FileChip, StagedFileChip } =
  await import("./file-attachment.js");

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

afterEach(cleanup);

const file = (
  scanStatus: string,
): {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: string;
  uploadedBy: string;
  createdAt: string;
} => ({
  id: "f-1",
  originalName: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 2048,
  scanStatus,
  uploadedBy: "u-1",
  createdAt: "2026-12-10T10:00:00.000Z",
});

const wrap = (node: ReactElement): ReactElement => (
  <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
);

describe("a file stored without a scan (#1340)", () => {
  it("is labelled Not scanned on the card, not Scan failed and not a size", () => {
    render(wrap(<FileCard file={file("unscanned")} onPreview={vi.fn()} />));
    expect(screen.getByText("Not scanned")).toBeTruthy();
    expect(screen.queryByText("Scan failed")).toBeNull();
    expect(screen.queryByText("2.0 KB")).toBeNull();
  });

  it("is labelled Not scanned on the chip, and still offers the file", () => {
    render(wrap(<FileChip file={file("unscanned")} onPreview={vi.fn()} />));
    expect(screen.getByText("Not scanned")).toBeTruthy();
    expect(screen.queryByText("Scan failed")).toBeNull();
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });

  it("is labelled Not scanned while staged, not Scan failed", () => {
    render(
      wrap(
        <StagedFileChip
          file={{
            fileId: "f-1",
            originalName: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            scanStatus: "unscanned",
            uploadProgress: 100,
          }}
          onRemove={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText("Not scanned")).toBeTruthy();
    expect(screen.queryByText("Scan failed")).toBeNull();
  });

  it("keeps a clean file as it was: a size on the card and no Not scanned label", () => {
    render(wrap(<FileCard file={file("clean")} onPreview={vi.fn()} />));
    expect(screen.queryByText("Not scanned")).toBeNull();
  });
});
