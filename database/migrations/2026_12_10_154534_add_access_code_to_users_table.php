<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->string('access_code', 32)->nullable()->unique()->after('name');
        });

        $now = now();
        foreach (['SAFIQ', 'FARIK'] as $code) {
            DB::table('users')->updateOrInsert(
                ['access_code' => $code],
                [
                    'name' => $code,
                    'email' => strtolower($code) . '@ppse.local',
                    'password' => Hash::make($code),
                    'created_at' => $now,
                    'updated_at' => $now,
                ]
            );
        }
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropUnique(['access_code']);
            $table->dropColumn('access_code');
        });
    }
};
