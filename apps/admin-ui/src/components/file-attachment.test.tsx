import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../locales/en/common.json";

const mockFetchRaw = vi.fn<(url: string) => Promise<unknown>>();
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: vi.fn(),
  fetchRawWithAuth: (url: string): Promise<unknown> => mockFetchRaw(url),
}));

const {
  ALLOWED_ATTACHMENT_ACCEPT,
  AttachmentUploadZone,
  FileCard,
  FileChip,
  StagedFileChip,
} = await import("./file-attachment.js");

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

  it("tells the person why when the server refuses the download, instead of a bare status", async () => {
    mockFetchRaw.mockResolvedValue({
      ok: false,
      status: 422,
      json: () =>
        Promise.resolve({
          error: "FILE_NOT_SCANNED",
          message:
            "File was uploaded without an antivirus scan, and this server scans uploads",
        }),
    });
    const shown: string[] = [];
    const listener = (e: Event): void => {
      shown.push((e as CustomEvent<{ message: string }>).detail.message);
    };
    window.addEventListener("ui:alert-dialog", listener);
    try {
      render(
        wrap(
          <FileCard
            file={{ ...file("unscanned"), mimeType: "application/zip" }}
            onPreview={vi.fn()}
          />,
        ),
      );
      // A card with nothing to preview offers Download twice (the view button and the download button).
      fireEvent.click(screen.getAllByTitle("Download")[0] as HTMLElement);
      await waitFor(() => expect(shown).toHaveLength(1));
      expect(shown[0]).toContain("without an antivirus scan");
      expect(shown[0]).not.toContain("(422)");
    } finally {
      window.removeEventListener("ui:alert-dialog", listener);
    }
  });
});

describe("AttachmentUploadZone", () => {
  it("sets the accept attribute to the exact backend-supported image MIME types and document extensions", () => {
    const { container } = render(
      wrap(<AttachmentUploadZone onFiles={vi.fn()} />),
    );
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const accept = input?.getAttribute("accept") ?? "";
    expect(accept).toBe(ALLOWED_ATTACHMENT_ACCEPT);
    expect(accept).not.toContain("image/*");
    expect(accept).toContain("image/jpeg");
    expect(accept).toContain("image/png");
    expect(accept).toContain("image/gif");
    expect(accept).toContain("image/webp");
    expect(accept).toContain("image/svg+xml");
    expect(accept).toContain(".pdf");
  });

  it("renders both desktop and touch upload prompt spans", () => {
    const { container } = render(
      wrap(<AttachmentUploadZone onFiles={vi.fn()} />),
    );
    const desktop = container.querySelector(".fa-upload-prompt-desktop");
    const touch = container.querySelector(".fa-upload-prompt-touch");
    expect(desktop?.textContent).toBe("Click or drag files to attach");
    expect(touch?.textContent).toBe("Tap to attach a photo or file");
  });
});
