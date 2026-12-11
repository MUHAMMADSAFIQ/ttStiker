<?php

namespace App\Http\Controllers;

use App\Models\Respondent;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Shuchkin\SimpleXLSXGen;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

class RespondentController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();

        $myRespondents = Respondent::where('user_id', $user->id)
            ->orderByDesc('updated_at')
            ->get();

        $myTotal = $myRespondents->count();
        $myTabulated = $myRespondents->where('is_tabulated', true)->count();
        $myUntabulated = $myTotal - $myTabulated;

        $safiqId = User::where('access_code', 'SAFIQ')->value('id');
        $farikId = User::where('access_code', 'FARIK')->value('id');

        $safiqTotal = $safiqId ? Respondent::where('user_id', $safiqId)->count() : 0;
        $farikTotal = $farikId ? Respondent::where('user_id', $farikId)->count() : 0;
        $safiqTabulated = $safiqId ? Respondent::where('user_id', $safiqId)->where('is_tabulated', true)->count() : 0;
        $farikTabulated = $farikId ? Respondent::where('user_id', $farikId)->where('is_tabulated', true)->count() : 0;

        return response()->json([
            'respondents' => $myRespondents,
            'stats' => [
                'total' => $myTotal,
                'tabulated' => $myTabulated,
                'untabulated' => $myUntabulated,
            ],
            'recap' => [
                'safiq_total' => $safiqTotal,
                'safiq_tabulated' => $safiqTabulated,
                'safiq_untabulated' => $safiqTotal - $safiqTabulated,
                'farik_total' => $farikTotal,
                'farik_tabulated' => $farikTabulated,
                'farik_untabulated' => $farikTotal - $farikTabulated,
                'all_total' => $safiqTotal + $farikTotal,
                'all_tabulated' => $safiqTabulated + $farikTabulated,
                'all_untabulated' => ($safiqTotal - $safiqTabulated) + ($farikTotal - $farikTabulated),
            ],
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'id' => ['nullable', 'integer'],
            'answers' => ['required', 'array'],
        ]);

        $user = $request->user();
        $answers = $data['answers'];

        $payload = [
            'kode_kpm' => $answers['ID_KPM'] ?? null,
            'wilayah' => $answers['ID_WIL'] ?? null,
            'klaster' => $answers['ID_KLASTER'] ?? null,
            'answers' => $answers,
        ];

        if (!empty($data['id'])) {
            $respondent = Respondent::where('id', $data['id'])
                ->where('user_id', $user->id)
                ->firstOrFail();
            $respondent->update($payload);
        } else {
            $payload['user_id'] = $user->id;
            $respondent = Respondent::create($payload);
        }

        return response()->json([
            'respondent' => $respondent->fresh(),
            'message' => 'Data responden berhasil disimpan ke database.',
        ]);
    }

    public function destroy(Request $request, Respondent $respondent): JsonResponse
    {
        if ($respondent->user_id !== $request->user()->id) {
            return response()->json(['message' => 'Akses ditolak.'], 403);
        }

        $wasTabulated = (bool) $respondent->is_tabulated;
        $respondent->delete();

        if ($wasTabulated) {
            $this->buildMasterExcelFile();
        }

        return response()->json(['ok' => true]);
    }

    public function tabulate(Request $request, Respondent $respondent): JsonResponse
    {
        if ($respondent->user_id !== $request->user()->id) {
            return response()->json(['message' => 'Akses ditolak.'], 403);
        }

        $lockPath = storage_path('app/tabulasi_inti_ppse.xlsx.lock');
        $lockHandle = fopen($lockPath, 'c+');
        if (!$lockHandle) {
            return response()->json(['message' => 'Gagal membuka kunci file Excel.'], 500);
        }

        try {
            flock($lockHandle, LOCK_EX);

            $updated = DB::transaction(function () use ($respondent) {
                $locked = Respondent::where('id', $respondent->id)->lockForUpdate()->firstOrFail();

                if ($locked->is_tabulated) {
                    abort(422, 'Responden ini sudah masuk Tabulasi Inti dan tidak dapat ditabulasi dua kali.');
                }

                $nextRow = ((int) Respondent::where('is_tabulated', true)->max('tabulated_row')) + 1;
                if ($nextRow < 2) {
                    $nextRow = 2; // Baris 1 adalah header
                }

                $locked->update([
                    'is_tabulated' => true,
                    'tabulated_at' => now(),
                    'tabulated_row' => $nextRow,
                ]);

                return $locked->fresh();
            });

            $this->buildMasterExcelFile();

            return response()->json([
                'respondent' => $updated,
                'message' => 'Berhasil dimasukkan ke Tabulasi Inti Excel (Baris ' . $updated->tabulated_row . ').',
            ]);
        } finally {
            flock($lockHandle, LOCK_UN);
            fclose($lockHandle);
        }
    }

    public function downloadMasterExcel(): BinaryFileResponse
    {
        $path = storage_path('app/tabulasi_inti_ppse.xlsx');
        if (!file_exists($path)) {
            $this->buildMasterExcelFile();
        }

        return response()->download($path, 'Tabulasi_Inti_PPSE_2026.xlsx');
    }

    public function rebuildMasterExcel(): JsonResponse
    {
        $this->buildMasterExcelFile();
        return response()->json(['message' => 'File Excel utama berhasil dibuat ulang dari database.']);
    }

    private function buildMasterExcelFile(): void
    {
        $records = Respondent::with('user:id,name,access_code')
            ->where('is_tabulated', true)
            ->orderBy('tabulated_row')
            ->orderBy('tabulated_at')
            ->get();

        $allAnswerKeys = [];
        foreach ($records as $rec) {
            if (is_array($rec->answers)) {
                foreach (array_keys($rec->answers) as $k) {
                    if (!in_array($k, $allAnswerKeys, true) && !str_starts_with($k, '_')) {
                        $allAnswerKeys[] = $k;
                    }
                }
            }
        }
        sort($allAnswerKeys);

        $header = array_merge(
            ['<b>No</b>', '<b>Kode KPM</b>', '<b>Wilayah</b>', '<b>Klaster Usaha</b>', '<b>Penginput</b>', '<b>Status</b>', '<b>Waktu Input</b>', '<b>Waktu Tabulasi</b>', '<b>Catatan Lapangan</b>'],
            array_map(fn ($k) => '<b>' . htmlspecialchars($k, ENT_QUOTES, 'UTF-8') . '</b>', $allAnswerKeys)
        );

        $safiqRows = [$header];
        $farikRows = [$header];
        $intiRows  = [$header];

        $safiqNo = 1;
        $farikNo = 1;
        $intiNo  = 1;

        foreach ($records as $rec) {
            $penginput = strtoupper($rec->user->access_code ?? $rec->user->name ?? '-');
            $ans = is_array($rec->answers) ? $rec->answers : [];

            $baseData = [
                $rec->kode_kpm ?? ($ans['ID_KPM'] ?? '-'),
                $rec->wilayah ?? ($ans['ID_WIL'] ?? '-'),
                $rec->klaster ?? ($ans['ID_KLASTER'] ?? '-'),
                $penginput,
                'Sudah Ditabulasi',
                optional($rec->created_at)->format('Y-m-d H:i:s'),
                optional($rec->tabulated_at)->format('Y-m-d H:i:s'),
                $ans['CATATAN_AKHIR'] ?? '',
            ];
            foreach ($allAnswerKeys as $k) {
                $baseData[] = $ans[$k] ?? '';
            }

            if ($penginput === 'SAFIQ') {
                $safiqRows[] = array_merge([$safiqNo++], $baseData);
            } elseif ($penginput === 'FARIK') {
                $farikRows[] = array_merge([$farikNo++], $baseData);
            }

            $intiRows[] = array_merge([$intiNo++], $baseData);
        }

        $xlsx = SimpleXLSXGen::fromArray($intiRows, 'TABULASI INTI');
        $xlsx->addSheet($safiqRows, 'SAFIQ');
        $xlsx->addSheet($farikRows, 'FARIK');

        $sectionPrefixes = [
            'A - Keluarga' => ['A'],
            'B - Ekonomi & Aset' => ['B'],
            'C - Sasaran' => ['C'],
            'D - Penyaluran' => ['D'],
            'E - Usaha' => ['E'],
            'Klaster Usaha' => ['PT', 'MM', 'JP', 'KM', 'PK'],
            'F - Manfaat Ekonomi' => ['F'],
            'G - Sosial' => ['G'],
            'H - Pelatihan' => ['H'],
            'I - Lintas OPD' => ['I'],
            'J - Keberlanjutan' => ['J'],
            'K - Perempuan' => ['K'],
            'L - Kendala' => ['L'],
            'M - Kepuasan' => ['M'],
            'N - Rekomendasi' => ['N'],
            'O - Observasi' => ['O', 'VAL', 'CATATAN'],
        ];

        foreach ($sectionPrefixes as $sheetName => $prefixes) {
            $secKeys = array_values(array_filter($allAnswerKeys, function ($k) use ($prefixes) {
                foreach ($prefixes as $p) {
                    if (str_starts_with($k, $p)) {
                        return true;
                    }
                }
                return false;
            }));

            $secHeader = array_merge(
                ['<b>No</b>', '<b>Penginput</b>', '<b>Kode KPM</b>', '<b>Wilayah</b>'],
                array_map(fn ($k) => '<b>' . htmlspecialchars($k, ENT_QUOTES, 'UTF-8') . '</b>', $secKeys)
            );
            $secRows = [$secHeader];

            foreach ($records as $idx => $rec) {
                $ans = is_array($rec->answers) ? $rec->answers : [];
                $row = [
                    $idx + 1,
                    strtoupper($rec->user->access_code ?? $rec->user->name ?? '-'),
                    $rec->kode_kpm ?? ($ans['ID_KPM'] ?? '-'),
                    $rec->wilayah ?? ($ans['ID_WIL'] ?? '-'),
                ];
                foreach ($secKeys as $k) {
                    $row[] = $ans[$k] ?? '';
                }
                $secRows[] = $row;
            }

            $xlsx->addSheet($secRows, $sheetName);
        }

        $xlsx->saveAs(storage_path('app/tabulasi_inti_ppse.xlsx'));
    }
}
