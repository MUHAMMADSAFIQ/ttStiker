<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('respondents', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('kode_kpm', 64)->nullable()->index();
            $table->string('wilayah', 160)->nullable();
            $table->string('klaster', 80)->nullable();
            $table->json('answers');
            $table->boolean('is_tabulated')->default(false)->index();
            $table->timestamp('tabulated_at')->nullable();
            $table->unsignedInteger('tabulated_row')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('respondents');
    }
};
