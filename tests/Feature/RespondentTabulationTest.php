<?php

namespace Tests\Feature;

use App\Models\Respondent;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class RespondentTabulationTest extends TestCase
{
    use RefreshDatabase;

    public function test_safiq_and_farik_input_tabulation_isolation_and_continuous_numbering(): void
    {
        $this->postJson('/api/login', ['access_code' => 'SAFIQ'])->assertOk();
        $this->postJson('/api/respondents', ['answers' => ['ID_KPM' => 'S-01', 'ID_WIL' => 'Desa A', 'ID_KLASTER' => 'Peternakan']])->assertOk();
        $this->postJson('/api/respondents', ['answers' => ['ID_KPM' => 'S-02', 'ID_WIL' => 'Desa A', 'ID_KLASTER' => 'Peternakan']])->assertOk();

        $safiqRes = $this->getJson('/api/respondents')->assertOk();
        $this->assertEquals(2, $safiqRes->json('stats.total'));
        $safiqIds = collect($safiqRes->json('respondents'))->pluck('id')->all();

        $this->postJson('/api/logout')->assertOk();

        $this->postJson('/api/login', ['access_code' => 'FARIK'])->assertOk();
        $this->postJson('/api/respondents', ['answers' => ['ID_KPM' => 'F-01', 'ID_WIL' => 'Desa B', 'ID_KLASTER' => 'Makanan dan minuman']])->assertOk();
        $this->postJson('/api/respondents', ['answers' => ['ID_KPM' => 'F-02', 'ID_WIL' => 'Desa B', 'ID_KLASTER' => 'Makanan dan minuman']])->assertOk();

        $farikRes = $this->getJson('/api/respondents')->assertOk();
        $this->assertEquals(2, $farikRes->json('stats.total'));
        $farikIds = collect($farikRes->json('respondents'))->pluck('id')->all();

        // Cross-user isolation: FARIK cannot tabulate or delete SAFIQ's respondent
        $this->postJson("/api/respondents/{$safiqIds[0]}/tabulate")->assertStatus(403);
        $this->deleteJson("/api/respondents/{$safiqIds[0]}")->assertStatus(403);

        // FARIK tabulates F-01 and F-02
        $this->postJson("/api/respondents/{$farikIds[0]}/tabulate")->assertOk();
        $this->postJson("/api/respondents/{$farikIds[1]}/tabulate")->assertOk();

        // Duplicate tabulation rejected
        $this->postJson("/api/respondents/{$farikIds[0]}/tabulate")->assertStatus(422);

        $this->postJson('/api/logout')->assertOk();

        // SAFIQ tabulates S-01 and S-02
        $this->postJson('/api/login', ['access_code' => 'SAFIQ'])->assertOk();
        $this->postJson("/api/respondents/{$safiqIds[0]}/tabulate")->assertOk();
        $this->postJson("/api/respondents/{$safiqIds[1]}/tabulate")->assertOk();

        $finalRecap = $this->getJson('/api/respondents')->assertOk();
        $this->assertEquals(4, $finalRecap->json('recap.all_total'));
        $this->assertEquals(4, $finalRecap->json('recap.all_tabulated'));

        $rows = Respondent::where('is_tabulated', true)->orderBy('tabulated_row')->pluck('tabulated_row')->all();
        $this->assertEquals([2, 3, 4, 5], $rows); // Baris 1 = header, baris 2-5 = 4 data berkesinambungan

        $this->assertFileExists(storage_path('app/tabulasi_inti_ppse.xlsx'));
    }
}
